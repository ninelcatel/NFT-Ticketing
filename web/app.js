(() => {
  "use strict";

  const MAX_SCAN_TICKETS = 300;
  const MAX_EVENTS = 200;
  const FEED_LIMIT = 40;
  const ACTIVITY_BLOCK_RANGE = 5000;

  const TICKET_EVENTS = [
    "EventCreated",
    "TicketPurchased",
    "EventCancelled",
    "RefundClaimed",
    "TicketCheckedIn",
    "ProceedsWithdrawn",
    "MarketplaceSet",
    "OwnershipTransferStarted",
    "OwnershipTransferred",
  ];

  const MARKET_EVENTS = [
    "TicketListed",
    "ListingUpdated",
    "ListingCancelled",
    "TicketResold",
    "ProceedsWithdrawn",
    "FeesWithdrawn",
    "FeeUpdated",
    "FeeRecipientUpdated",
    "OwnershipTransferStarted",
    "OwnershipTransferred",
  ];

  const state = {
    deployments: null,
    provider: null,
    browser: null,
    signer: null,
    account: "",
    walletChainId: 0n,
    chainId: 0n,
    wrongChain: false,
    readOnly: true,
    contracts: null,
    write: null,
    interfaces: [],
    events: [],
    tickets: [],
    eventMap: new Map(),
    feeBps: 0,
    feeRecipient: "",
    marketOwner: "",
    ticketOwner: "",
    ticketPendingOwner: "",
    marketPendingOwner: "",
    pendingFees: 0n,
    myProceeds: 0n,
    balance: 0n,
    ethUsd: null,
    ethUsdUpdatedAt: null,
    chainNow: Math.floor(Date.now() / 1000),
    feed: [],
    lastPayload: null,
    signTicketId: "",
    lastSignTicket: "",
    busy: false,
    refreshSeq: 0,
    refreshTimer: null,
    listeners: [],
  };

  const $ = (selector) => document.querySelector(selector);

  const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ESCAPES[char]);
  }

  function shortAddr(value) {
    if (!value) return "-";
    const text = String(value);
    return text.length > 12 ? `${text.slice(0, 6)}...${text.slice(-4)}` : text;
  }

  function formatEth(wei, digits = 4) {
    let text;
    try {
      text = ethers.formatEther(wei ?? 0n);
    } catch {
      text = "0";
    }
    const [whole, fraction = ""] = text.split(".");
    const trimmed = fraction.slice(0, digits).replace(/0+$/, "");
    return trimmed ? `${whole}.${trimmed}` : whole;
  }

  function formatUsd(wei) {
    if (!state.ethUsd) return "";
    const usd = Number(ethers.formatEther(wei ?? 0n)) * state.ethUsd;
    return `~$${usd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function formatDateParts(seconds) {
    const date = new Date(Number(seconds) * 1000);
    return {
      date: date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }),
      time: date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
    };
  }

  function toLocalInput(seconds) {
    const date = new Date(Number(seconds) * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function fromLocalInput(value) {
    const millis = new Date(value).getTime();
    if (!Number.isFinite(millis)) return null;
    return Math.floor(millis / 1000);
  }

  function toBigInt(value, label) {
    try {
      return BigInt(String(value).trim());
    } catch {
      throw new Error(`${label} must be a whole number`);
    }
  }

  function sameAddress(a, b) {
    return Boolean(a) && Boolean(b) && String(a).toLowerCase() === String(b).toLowerCase();
  }

  function canTransact() {
    return Boolean(state.signer && state.account && !state.readOnly && !state.wrongChain);
  }

  function eventById(id) {
    return state.eventMap.get(String(id));
  }

  function ticketById(id) {
    return state.tickets.find((entry) => String(entry.id) === String(id));
  }

  function myTickets() {
    if (!state.account) return [];
    return state.tickets.filter((entry) => sameAddress(entry.owner, state.account));
  }

  function metadataLink(uri) {
    if (!uri) return "";
    if (uri.startsWith("ipfs://")) {
      return `https://ipfs.io/ipfs/${uri.slice("ipfs://".length).replace(/^ipfs\//, "")}`;
    }
    if (uri.startsWith("ar://")) {
      return `https://arweave.net/${uri.slice("ar://".length)}`;
    }
    if (/^https?:\/\//i.test(uri)) return uri;
    return "";
  }

  function errorInterfaces() {
    return state.interfaces;
  }

  function findRevertData(err) {
    const candidates = [
      err?.data,
      err?.error?.data,
      err?.info?.error?.data,
      err?.revert?.data,
      err?.info?.error?.data?.data,
      err?.error?.data?.data,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && /^0x[0-9a-fA-F]{8,}$/.test(candidate)) return candidate;
    }
    return null;
  }

  function describeError(err) {
    if (!err) return "unknown error";
    if (err.code === "ACTION_REJECTED" || err.code === 4001) return "transaction rejected in wallet";

    const data = findRevertData(err);
    if (data) {
      for (const iface of errorInterfaces()) {
        try {
          const parsed = iface.parseError(data);
          if (parsed) {
            const args = parsed.args.map((arg) => String(arg)).join(", ");
            return `${parsed.name}(${args})`;
          }
        } catch {
          // try the next interface
        }
      }
    }

    if (err.revert?.name) {
      const args = (err.revert.args || []).map((arg) => String(arg)).join(", ");
      return `${err.revert.name}(${args})`;
    }

    const short = err.shortMessage || err.message || String(err);
    const nested = err.info?.error?.message || err.error?.message;
    if (nested && !String(short).includes(nested)) return `${short}: ${nested}`;
    return String(short);
  }

  function showStatus(kind, title, detail) {
    const box = $("#tx-status");
    if (!box) return;
    box.hidden = false;
    box.className = `tx-status ${kind}`;
    const spinner = kind === "pending" ? '<span class="spinner"></span>' : "";
    box.innerHTML = `
      <div class="tx-head">
        <strong>${spinner}${esc(title)}</strong>
        <button type="button" class="tx-close" data-action="close-status" aria-label="Close">x</button>
      </div>
      <div class="tx-detail">${esc(detail || "")}</div>
    `;
    window.clearTimeout(showStatus.timer);
    if (kind !== "pending") {
      showStatus.timer = window.setTimeout(() => {
        box.hidden = true;
      }, kind === "error" ? 20000 : 10000);
    }
  }

  function showNotice(message, kind = "info", action = null) {
    const box = $("#notice");
    if (!box) return;
    box.hidden = false;
    box.className = `notice ${kind}`;
    box.innerHTML = `<div>${esc(message)}</div>`;
    if (action) {
      const row = document.createElement("div");
      row.className = "notice-actions";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ghost small";
      button.textContent = action.label;
      button.dataset.action = action.action;
      row.appendChild(button);
      box.appendChild(row);
    }
  }

  function hideNotice() {
    const box = $("#notice");
    if (box) box.hidden = true;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showStatus("success", "Copied", "The value is on your clipboard.");
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
      showStatus("success", "Copied", "The value is on your clipboard.");
    }
  }

  function setBusy(busy) {
    state.busy = busy;
    document.body.classList.toggle("busy", busy);
  }

  function requireWallet() {
    if (canTransact()) return true;
    if (state.wrongChain) {
      showStatus("error", "Wrong network", "Switch the wallet to the deployment chain first.");
    } else if (!state.account) {
      showStatus("error", "Connect a wallet", "Connect an injected wallet to send transactions.");
    } else {
      showStatus("error", "Read-only mode", "The app cannot sign transactions right now.");
    }
    return false;
  }

  function makeContracts(provider) {
    const d = state.deployments;
    return {
      ticket: new ethers.Contract(d.eventTicket, d.abi.eventTicket, provider),
      market: new ethers.Contract(d.marketplace, d.abi.marketplace, provider),
      oracle: new ethers.Contract(d.priceOracle, d.abi.priceOracle, provider),
    };
  }

  function setupContracts() {
    if (!state.deployments || !state.provider) return;
    state.contracts = makeContracts(state.provider);
    state.interfaces = [
      new ethers.Interface(state.deployments.abi.eventTicket),
      new ethers.Interface(state.deployments.abi.marketplace),
      new ethers.Interface(state.deployments.abi.priceOracle),
    ];
    state.write = state.signer
      ? {
          ticket: state.contracts.ticket.connect(state.signer),
          market: state.contracts.market.connect(state.signer),
        }
      : null;
  }

  function fallbackProvider() {
    const d = state.deployments;
    return new ethers.JsonRpcProvider(d.rpcUrl || "http://127.0.0.1:8545");
  }

  async function transact(label, contract, method, args = [], overrides = {}) {
    if (!canTransact()) {
      requireWallet();
      return null;
    }
    const fn = contract?.[method];
    if (typeof fn !== "function") {
      showStatus("error", `${label} failed`, `Contract method ${method} is missing from the ABI.`);
      return null;
    }

    setBusy(true);
    let receipt = null;
    try {
      showStatus("pending", `${label}...`, "Estimating gas");
      const estimate = await fn.estimateGas(...args, overrides);
      const gasLimit = (estimate * 120n) / 100n;
      showStatus("pending", `${label}...`, `Gas estimate ${estimate} (limit ${gasLimit}). Confirm in wallet.`);
      const tx = await fn(...args, { ...overrides, gasLimit });
      showStatus("pending", `${label}...`, `Waiting for confirmation: ${tx.hash}`);
      receipt = await tx.wait();
      const gasPrice = receipt.gasPrice ?? receipt.effectiveGasPrice ?? 0n;
      const cost = receipt.gasUsed * gasPrice;
      showStatus(
        "success",
        `${label} confirmed`,
        `Block ${receipt.blockNumber} | gas ${receipt.gasUsed} | ${formatEth(cost, 8)} ETH at ${gasPrice} wei`,
      );
    } catch (err) {
      showStatus("error", `${label} failed`, describeError(err));
      receipt = null;
    } finally {
      setBusy(false);
    }

    if (receipt) await refreshAll();
    return receipt;
  }

  function scheduleRefresh(delay = 400) {
    window.clearTimeout(state.refreshTimer);
    state.refreshTimer = window.setTimeout(() => {
      refreshAll();
    }, delay);
  }

  async function refreshAll() {
    if (!state.deployments || !state.contracts) return;
    const seq = ++state.refreshSeq;
    const { ticket, market, oracle } = state.contracts;

    try {
      const [
        block,
        countRaw,
        nextRaw,
        feeBpsRaw,
        feeRecipientRaw,
        pendingFeesRaw,
        marketOwnerRaw,
        ethUsdRaw,
        ticketOwnerRaw,
        ticketPendingRaw,
        marketPendingRaw,
      ] = await Promise.all([
        state.provider.getBlock("latest").catch(() => null),
        ticket.eventCount(),
        ticket.nextTicketId(),
        market.feeBps(),
        market.feeRecipient().catch(() => state.feeRecipient),
        market.pendingFees(),
        market.owner(),
        oracle.latestEthUsd().catch(() => null),
        ticket.owner(),
        ticket.pendingOwner(),
        market.pendingOwner(),
      ]);

      const eventCount = Math.min(Number(countRaw), MAX_EVENTS);
      const eventIds = Array.from({ length: eventCount }, (_, index) => BigInt(index + 1));
      const events = await Promise.all(
        eventIds.map(async (id) => {
          try {
            const [info, balance] = await Promise.all([
              ticket.getEventInfo(id),
              ticket.eventBalance(id),
            ]);
            return { id, info, balance };
          } catch {
            return null;
          }
        }),
      );

      const nextTicketId = Number(nextRaw);
      const scanCount = Math.max(0, Math.min(nextTicketId - 1, MAX_SCAN_TICKETS));
      const ticketIds = Array.from({ length: scanCount }, (_, index) => BigInt(index + 1));
      const tickets = await Promise.all(
        ticketIds.map(async (id) => {
          try {
            const data = await ticket.getTicket(id);
            const [owner, listing, resellable, cap] = await Promise.all([
              ticket.ownerOf(id).catch(() => null),
              market.getListing(id).catch(() => null),
              ticket.isTicketResellable(id).catch(() => false),
              ticket.maxResalePrice(id).catch(() => 0n),
            ]);
            if (!owner) return null;
            return {
              id,
              ticket: data,
              owner: String(owner).toLowerCase(),
              listing,
              resellable,
              cap,
            };
          } catch {
            return null;
          }
        }),
      );

      let myProceeds = 0n;
      let balance = 0n;
      if (state.account) {
        [myProceeds, balance] = await Promise.all([
          market.pendingProceeds(state.account).catch(() => 0n),
          state.provider.getBalance(state.account).catch(() => 0n),
        ]);
      }

      if (seq !== state.refreshSeq) return;

      const cleanEvents = events.filter(Boolean);
      state.events = cleanEvents;
      state.eventMap = new Map(cleanEvents.map((entry) => [String(entry.id), entry]));
      state.tickets = tickets.filter(Boolean).map((entry) => ({
        ...entry,
        event: state.eventMap.get(String(entry.ticket.eventId)),
      }));
      state.feeBps = Number(feeBpsRaw);
      state.feeRecipient = String(feeRecipientRaw);
      state.pendingFees = pendingFeesRaw;
      state.marketOwner = String(marketOwnerRaw);
      state.ticketOwner = String(ticketOwnerRaw);
      state.ticketPendingOwner = String(ticketPendingRaw);
      state.marketPendingOwner = String(marketPendingRaw);
      state.myProceeds = myProceeds;
      state.balance = balance;
      state.chainNow = block ? Number(block.timestamp) : Math.floor(Date.now() / 1000);
      state.ethUsd = ethUsdRaw ? Number(ethers.formatUnits(ethUsdRaw[0], ethUsdRaw[1])) : null;
      state.ethUsdUpdatedAt = ethUsdRaw ? Number(ethUsdRaw[2]) : null;

      if (!state.wrongChain) hideNotice();
      renderAll();
    } catch (err) {
      if (seq !== state.refreshSeq) return;
      showNotice(
        `Cannot read the contracts: ${describeError(err)}. Start Anvil and run the deploy script, then retry.`,
        "warn",
        { label: "Retry", action: "refresh" },
      );
    }
  }

  // price plus the age of the Chainlink answer, flagged when it is older than a few heartbeats
  function oracleLabel() {
    if (!state.ethUsd) return "n/a";
    const price = `$${state.ethUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (!state.ethUsdUpdatedAt) return price;
    const age = Math.max(0, (state.chainNow || Math.floor(Date.now() / 1000)) - state.ethUsdUpdatedAt);
    let text;
    if (age < 90) text = `${age}s ago`;
    else if (age < 5400) text = `${Math.round(age / 60)} min ago`;
    else if (age < 172800) text = `${Math.round(age / 3600)} h ago`;
    else text = `${Math.round(age / 86400)} d ago`;
    return age > 10800 ? `${price} (stale, ${text})` : `${price} (${text})`;
  }

  function renderWallet() {
    const box = $("#wallet");
    if (!box) return;

    const hasWallet = Boolean(window.ethereum);
    const oracleText = oracleLabel();

    if (!state.account) {
      box.innerHTML = `
        <div class="wallet-empty">
          <h3>Connect a wallet</h3>
          <p>
            ${hasWallet
              ? "Use an injected wallet to buy tickets, resell them and submit check-ins."
              : "No injected wallet detected. Install MetaMask to send transactions."}
          </p>
          ${hasWallet
            ? '<button type="button" class="primary" data-action="connect">Connect wallet</button>'
            : '<a class="button-link" href="https://metamask.io/download/" target="_blank" rel="noreferrer">Get MetaMask</a>'}
          <p class="hint" style="margin-top:12px">
            Read-only data from chain ${esc(Number(state.chainId) || "?")}.
            ETH/USD ${esc(oracleText)}.
          </p>
        </div>
      `;
      return;
    }

    const chainOk = !state.wrongChain;
    box.innerHTML = `
      <div class="wallet-grid">
        <div class="wallet-item">
          <span>Account</span>
          <strong title="${esc(state.account)}">${esc(shortAddr(state.account))}</strong>
        </div>
        <div class="wallet-item">
          <span>Balance</span>
          <strong>${formatEth(state.balance)} ETH</strong>
        </div>
        <div class="wallet-item">
          <span>Network</span>
          <strong class="${chainOk ? "ok" : "bad"}">
            chain ${esc(Number(state.walletChainId) || "?")} ${chainOk ? "(ok)" : "(wrong)"}
          </strong>
        </div>
        <div class="wallet-item">
          <span>ETH/USD</span>
          <strong>${esc(oracleText)}</strong>
        </div>
      </div>
      <div class="wallet-actions">
        <button type="button" class="ghost small" data-action="copy-address">Copy address</button>
        ${state.wrongChain ? '<button type="button" class="primary small" data-action="switch-network">Switch network</button>' : ""}
        <button type="button" class="ghost small" data-action="disconnect">Disconnect</button>
      </div>
    `;
  }

  function eventStatus(ev) {
    const now = state.chainNow;
    const start = Number(ev.info.startTime);
    const end = Number(ev.info.endTime);
    const sold = BigInt(ev.info.sold);
    const max = BigInt(ev.info.maxSupply);

    if (ev.info.cancelled) return { label: "cancelled", cls: "cancelled", canBuy: false };
    if (now >= end) return { label: "ended", cls: "ended", canBuy: false };
    if (now >= start) return { label: "live", cls: "live", canBuy: false };
    if (sold >= max) return { label: "sold out", cls: "sold-out", canBuy: false };
    return { label: "on sale", cls: "on-sale", canBuy: true };
  }

  function renderEvents() {
    const list = $("#event-list");
    if (!list) return;

    const ordered = state.events.slice().sort((a, b) => Number(b.id - a.id));
    if (!ordered.length) {
      list.innerHTML = '<div class="empty">No events yet. Create one below, or deploy and refresh.</div>';
      return;
    }

    list.innerHTML = ordered
      .map((ev) => {
        const info = ev.info;
        const status = eventStatus(ev);
        const sold = BigInt(info.sold);
        const max = BigInt(info.maxSupply);
        const percent = max > 0n ? Number((sold * 10000n) / max) / 100 : 0;
        const isOrganizer = sameAddress(info.organizer, state.account);
        const started = state.chainNow >= Number(info.startTime);
        const ended = state.chainNow > Number(info.endTime);
        const canCancel = isOrganizer && canTransact() && !info.cancelled && !started;
        const canWithdraw =
          isOrganizer &&
          canTransact() &&
          !info.cancelled &&
          !info.proceedsWithdrawn &&
          ended &&
          ev.balance > 0n;
        const canBuy = status.canBuy && canTransact() && sold < max;
        const link = metadataLink(info.metadataURI);
        const start = formatDateParts(info.startTime);
        const end = formatDateParts(info.endTime);

        return `
          <article class="card event-card">
            <div class="card-top">
              <div>
                <h3>${esc(info.name)}</h3>
                <p class="sub">Event #${esc(ev.id)} by ${isOrganizer ? "you" : esc(shortAddr(info.organizer))}</p>
              </div>
              <div class="badges">
                <span class="badge ${status.cls}">${esc(status.label)}</span>
                ${info.proceedsWithdrawn ? '<span class="badge ended">proceeds withdrawn</span>' : ""}
              </div>
            </div>
            <div class="facts">
              <div>
                <span>Face value</span>
                <strong>${formatEth(info.faceValue)} ETH</strong>
                <small>${formatUsd(info.faceValue)}</small>
              </div>
              <div>
                <span>Sold</span>
                <strong>${sold} / ${max}</strong>
                <small>${formatEth(ev.balance)} ETH in escrow</small>
              </div>
              <div>
                <span>Starts</span>
                <strong>${esc(start.date)}</strong>
                <small>${esc(start.time)}</small>
              </div>
              <div>
                <span>Ends</span>
                <strong>${esc(end.date)}</strong>
                <small>${esc(end.time)}</small>
              </div>
            </div>
            <div class="progress" aria-hidden="true"><span style="width:${percent}%"></span></div>
            <div class="meta-row">
              <span>Verifier: <span title="${esc(info.verifier)}">${esc(shortAddr(info.verifier))}</span></span>
              <span>Metadata: ${link ? `<a href="${esc(link)}" target="_blank" rel="noreferrer">${esc(info.metadataURI)}</a>` : esc(info.metadataURI || "none")}</span>
            </div>
            <div class="card-foot">
              <div class="actions">
                ${canBuy ? `<button type="button" class="primary" data-action="buy-ticket" data-id="${ev.id}">Buy for ${formatEth(info.faceValue)} ETH</button>` : ""}
                ${canCancel ? `<button type="button" class="danger" data-action="cancel-event" data-id="${ev.id}">Cancel event</button>` : ""}
                ${canWithdraw ? `<button type="button" class="ghost" data-action="withdraw-event" data-id="${ev.id}">Withdraw ${formatEth(ev.balance)} ETH</button>` : ""}
                ${!canTransact() && status.canBuy ? '<span class="hint">Connect a wallet to buy.</span>' : ""}
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderTickets() {
    const list = $("#ticket-list");
    if (!list) return;

    if (!state.account) {
      list.innerHTML = '<div class="empty">Connect a wallet to see the tickets it owns.</div>';
      return;
    }

    const entries = myTickets().sort((a, b) => Number(a.id - b.id));
    if (!entries.length) {
      list.innerHTML = '<div class="empty">No tickets owned by this account yet.</div>';
      return;
    }

    list.innerHTML = entries
      .map((entry) => {
        const { id, ticket, event, listing, resellable, cap } = entry;
        const info = event?.info;
        const checkedIn = ticket.checkedIn;
        const activeListing = Boolean(listing?.active);
        const canRefund = Boolean(info?.cancelled) && !ticket.refunded;
        const blockActions = canTransact() ? "" : "disabled";
        let body = "";

        if (activeListing) {
          body = `
            <div class="inline-form">
              <label>
                Price (ETH)
                <input type="number" min="0" step="0.0001" value="${formatEth(listing.price)}" data-price="${id}">
              </label>
              <button type="button" class="ghost small" data-action="update-listing" data-id="${id}" ${blockActions}>Update price</button>
              <button type="button" class="danger small" data-action="cancel-listing" data-id="${id}" ${blockActions}>Cancel listing</button>
            </div>
            <p class="hint">Listed for ${formatEth(listing.price)} ETH. Cap ${formatEth(cap)} ETH.</p>
          `;
        } else if (resellable) {
          body = `
            <div class="inline-form">
              <label>
                Resale price (ETH)
                <input type="number" min="0" step="0.0001" value="${formatEth(ticket.faceValue)}" data-price="${id}">
              </label>
              <button type="button" class="primary small" data-action="list-ticket" data-id="${id}" ${blockActions}>List ticket</button>
            </div>
            <p class="hint">Cap is face value: ${formatEth(cap)} ETH. The marketplace fee is paid by the seller and is fixed when you list (it can only go down).</p>
          `;
        } else if (checkedIn) {
          body = '<p class="hint">Checked in. Resale is closed.</p>';
        } else if (info?.cancelled) {
          body = '<p class="hint">Event cancelled. Claim the refund to burn the ticket.</p>';
        } else {
          body = '<p class="hint">Resale is closed because the event has started or the ticket is not transferable.</p>';
        }

        return `
          <article class="card ticket-card">
            <div class="ticket-head">
              <div>
                <h4>${esc(info?.name || `Event #${ticket.eventId}`)}</h4>
                <p class="sub">Ticket #${esc(id)} - face value ${formatEth(ticket.faceValue)} ETH</p>
              </div>
              <div class="badges">
                ${checkedIn ? '<span class="badge checked">checked in</span>' : ""}
                ${activeListing ? '<span class="badge listed">listed</span>' : ""}
                ${ticket.refunded ? '<span class="badge ended">refunded</span>' : ""}
              </div>
            </div>
            <div class="ticket-body">
              ${body}
              <div class="actions">
                ${!checkedIn && !info?.cancelled ? `<button type="button" class="ghost small" data-action="select-sign" data-id="${id}">Sign check-in</button>` : ""}
                ${canRefund ? `<button type="button" class="danger small" data-action="claim-refund" data-id="${id}" ${blockActions}>Claim refund</button>` : ""}
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  // two-step ownership (Ownable2Step): the owner proposes, the new owner must accept
  function renderOwnership() {
    const box = $("#ownership-list");
    if (!box) return;

    const rows = [
      { key: "ticket", title: "Ticket contract", owner: state.ticketOwner, pending: state.ticketPendingOwner },
      { key: "market", title: "Marketplace", owner: state.marketOwner, pending: state.marketPendingOwner },
    ];
    const noPending = (value) => !value || /^0x0{40}$/i.test(value);

    // refreshes re-render the cards, keep what the user was typing
    const typed = {};
    const focused = document.activeElement?.id;
    box.querySelectorAll("input").forEach((input) => {
      typed[input.id] = input.value;
    });

    box.innerHTML = rows
      .map(({ key, title, owner, pending }) => {
        const isOwner = sameAddress(owner, state.account);
        const hasPending = !noPending(pending);
        const isPending = hasPending && sameAddress(pending, state.account);
        const disabled = canTransact() ? "" : "disabled";
        return `
          <article class="owner-card" data-owner-key="${key}">
            <h3>${title}</h3>
            <p class="hint">Owner: ${isOwner ? "you" : esc(shortAddr(owner))}${hasPending ? ` | pending: ${isPending ? "you" : esc(shortAddr(pending))}` : ""}</p>
            ${
              isOwner
                ? `<div class="owner-form">
                    <input id="owner-input-${key}" type="text" placeholder="New owner 0x..." spellcheck="false" autocomplete="off">
                    <button type="button" class="ghost small" data-action="transfer-ownership" data-target="${key}" ${disabled}>Propose</button>
                  </div>`
                : ""
            }
            ${isPending ? `<button type="button" class="primary small" data-action="accept-ownership" data-target="${key}" ${disabled}>Accept ownership</button>` : ""}
          </article>
        `;
      })
      .join("");

    box.querySelectorAll("input").forEach((input) => {
      if (typed[input.id] !== undefined) input.value = typed[input.id];
      if (input.id === focused) input.focus();
    });
  }

  function renderMarket() {
    const summary = $("#market-summary");
    const list = $("#listing-list");
    if (!summary || !list) return;

    const isMarketOwner = sameAddress(state.marketOwner, state.account);
    summary.innerHTML = `
      <div class="market-stats">
        <div>
          <span>Fee</span>
          <strong>${(state.feeBps / 100).toFixed(2)}%</strong>
        </div>
        <div>
          <span>Your proceeds</span>
          <strong>${formatEth(state.myProceeds)} ETH</strong>
        </div>
        <div>
          <span>Pending fees</span>
          <strong>${formatEth(state.pendingFees)} ETH</strong>
        </div>
      </div>
      <div class="market-actions">
        ${state.myProceeds > 0n ? `<button type="button" class="ghost small" data-action="withdraw-proceeds" ${canTransact() ? "" : "disabled"}>Withdraw proceeds</button>` : ""}
        ${isMarketOwner && state.pendingFees > 0n ? `<button type="button" class="ghost small" data-action="withdraw-fees" ${canTransact() ? "" : "disabled"}>Withdraw fees</button>` : ""}
        <span class="hint">Fee recipient: ${esc(shortAddr(state.feeRecipient))}</span>
      </div>
    `;

    const listings = state.tickets
      .filter((entry) => entry.listing?.active)
      .sort((a, b) => Number(a.id - b.id));

    if (!listings.length) {
      list.innerHTML = '<div class="empty">No active resale listings.</div>';
      return;
    }

    list.innerHTML = listings
      .map((entry) => {
        const { id, listing, event, owner, resellable } = entry;
        const price = listing.price;
        // fee is snapshotted at listing time and can only go down afterwards
        const effectiveBps = BigInt(Math.min(Number(listing.feeBps), Number(state.feeBps)));
        const fee = (price * effectiveBps) / 10000n;
        const sellerAmount = price - fee;
        const isSeller = sameAddress(listing.seller, state.account);
        const canBuy = canTransact() && !isSeller && resellable && sameAddress(listing.seller, owner);

        return `
          <article class="row-card">
            <div class="row-main">
              <strong>${esc(event?.info?.name || `Event #${entry.ticket.eventId}`)} - ticket #${esc(id)}</strong>
              <small>Seller: ${isSeller ? "you" : esc(shortAddr(listing.seller))}${resellable ? "" : " - not resellable now"}</small>
            </div>
            <div class="row-side">
              <strong>${formatEth(price)} ETH</strong>
              <small>fee ${formatEth(fee)} ETH, seller gets ${formatEth(sellerAmount)} ETH</small>
              ${canBuy
                ? `<button type="button" class="primary small" data-action="buy-listing" data-id="${id}" style="margin-top:6px">Buy</button>
                   <small class="hint" style="display:block;margin-top:4px">If the event is cancelled, a refund pays the face value to the current holder, not what was paid here.</small>`
                : isSeller
                  ? '<small>your listing</small>'
                  : ""}
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderCheckin() {
    const select = $("#sign-ticket");
    const nonceInput = $("#sign-nonce");
    const deadlineInput = $("#sign-deadline");
    if (!select || !nonceInput || !deadlineInput) return;

    const eligible = myTickets()
      .filter((entry) => !entry.ticket.checkedIn && !entry.event?.info?.cancelled)
      .sort((a, b) => Number(a.id - b.id));

    const previous = state.signTicketId || select.value;
    select.innerHTML = eligible.length
      ? eligible
          .map((entry) => {
            const name = entry.event?.info?.name || `Event #${entry.ticket.eventId}`;
            return `<option value="${entry.id}">#${entry.id} - ${esc(name)}</option>`;
          })
          .join("")
      : '<option value="">No eligible tickets</option>';

    const exists = eligible.some((entry) => String(entry.id) === String(previous));
    select.value = exists ? String(previous) : eligible.length ? String(eligible[0].id) : "";
    state.signTicketId = select.value;

    if (state.signTicketId && state.signTicketId !== state.lastSignTicket) {
      const entry = ticketById(state.signTicketId);
      if (entry?.event?.info) {
        deadlineInput.value = toLocalInput(entry.event.info.endTime);
        nonceInput.value = String(Date.now());
      }
      state.lastSignTicket = state.signTicketId;
    }

    const signButton = document.querySelector('#sign-form button[type="submit"]');
    if (signButton) signButton.disabled = !eligible.length || !canTransact();

    renderVerifierHint();
  }

  function renderVerifierHint() {
    const hint = $("#verifier-hint");
    const input = $("#verify-ticket");
    if (!hint || !input) return;

    const id = String(input.value || "").trim();
    if (!id) {
      hint.textContent = "Only the event verifier can submit.";
      return;
    }
    const entry = ticketById(id);
    if (!entry?.event?.info) {
      hint.textContent = "Ticket not found. Check the id.";
      return;
    }
    const verifier = entry.event.info.verifier;
    const matches = sameAddress(verifier, state.account);
    hint.textContent = `Verifier for event #${entry.ticket.eventId}: ${verifier}${matches ? " (connected)" : ""}`;
  }

  function renderPayload() {
    const box = $("#payload-box");
    const pre = $("#payload");
    if (!box || !pre) return;
    box.hidden = !state.lastPayload;
    pre.textContent = state.lastPayload ? JSON.stringify(state.lastPayload, null, 2) : "";
  }

  function renderActivity() {
    const feed = $("#activity-feed");
    if (!feed) return;
    if (!state.feed.length) {
      feed.innerHTML = '<li class="empty">No contract events seen yet.</li>';
      return;
    }
    feed.innerHTML = state.feed
      .map(
        (item) => `
          <li>
            <span class="feed-dot ${esc(item.kind)}"></span>
            <div class="feed-text">
              ${esc(item.text)}
              <time>block ${esc(item.block)}${item.market ? " - marketplace" : ""}</time>
            </div>
          </li>
        `,
      )
      .join("");
  }

  function renderContractInfo() {
    const info = $("#contract-info");
    const d = state.deployments;
    if (!info || !d) return;
    info.innerHTML = `Ticket ${esc(shortAddr(d.eventTicket))} | Market ${esc(shortAddr(d.marketplace))} | Oracle ${esc(shortAddr(d.priceOracle))} | chain ${esc(d.chainId)}`;
  }

  function renderAll() {
    renderWallet();
    renderEvents();
    renderTickets();
    renderMarket();
    renderOwnership();
    renderCheckin();
    renderActivity();
    renderPayload();
    renderContractInfo();
  }

  function feedItem(name, payload, source) {
    const args = payload?.args || payload?.log?.args || [];
    const log = payload?.log || payload;
    const block = log?.blockNumber ?? "-";
    const key = `${log?.transactionHash || "tx"}:${log?.index ?? Math.random().toString(36).slice(2)}`;
    const arg = (keyName) => args?.[keyName] ?? "";
    const market = source === "market";
    let text = `${name}`;
    let kind = market ? "market" : "";

    switch (name) {
      case "EventCreated":
        text = `event #${arg("eventId")} "${arg("name")}" created by ${shortAddr(arg("organizer"))}`;
        break;
      case "TicketPurchased":
        text = `${shortAddr(arg("buyer"))} bought ticket #${arg("ticketId")} for ${formatEth(arg("price"))} ETH`;
        break;
      case "EventCancelled":
        text = `event #${arg("eventId")} cancelled`;
        kind = "refund";
        break;
      case "RefundClaimed":
        text = `${shortAddr(arg("holder"))} refunded ticket #${arg("ticketId")} for ${formatEth(arg("amount"))} ETH`;
        kind = "refund";
        break;
      case "TicketCheckedIn":
        text = `ticket #${arg("ticketId")} checked in by ${shortAddr(arg("verifier"))}`;
        kind = "checkin";
        break;
      case "TicketListed":
        text = `ticket #${arg("ticketId")} listed by ${shortAddr(arg("seller"))} for ${formatEth(arg("price"))} ETH`;
        break;
      case "ListingUpdated":
        text = `ticket #${arg("ticketId")} relisted at ${formatEth(arg("price"))} ETH`;
        break;
      case "ListingCancelled":
        text = `ticket #${arg("ticketId")} listing cancelled`;
        break;
      case "TicketResold":
        text = `ticket #${arg("ticketId")} resold to ${shortAddr(arg("buyer"))} for ${formatEth(arg("price"))} ETH`;
        break;
      case "ProceedsWithdrawn":
        text = market
          ? `${shortAddr(arg("seller"))} withdrew ${formatEth(arg("amount"))} ETH of resale proceeds`
          : `event #${arg("eventId")} proceeds of ${formatEth(arg("amount"))} ETH withdrawn`;
        break;
      case "FeesWithdrawn":
        text = `${shortAddr(arg("recipient"))} withdrew ${formatEth(arg("amount"))} ETH of fees`;
        break;
      case "FeeUpdated":
        text = `marketplace fee set to ${(Number(arg("feeBps")) / 100).toFixed(2)}%`;
        break;
      case "FeeRecipientUpdated":
        text = `fee recipient set to ${shortAddr(arg("recipient"))}`;
        break;
      case "OwnershipTransferStarted":
        text = `${market ? "marketplace" : "ticket contract"}: ownership offered to ${shortAddr(arg("newOwner"))}`;
        kind = "owner";
        break;
      case "OwnershipTransferred":
        text = `${market ? "marketplace" : "ticket contract"}: ${shortAddr(arg("newOwner"))} is the new owner`;
        kind = "owner";
        break;
      case "MarketplaceSet":
        text = `marketplace set to ${shortAddr(arg("marketplace"))}`;
        break;
      default:
        text = name;
    }

    return { key, text, block, market, kind };
  }

  function addFeedItem(item) {
    if (!item) return;
    if (state.feed.some((entry) => entry.key === item.key)) return;
    state.feed.unshift(item);
    state.feed = state.feed.slice(0, FEED_LIMIT);
    renderActivity();
  }

  function handleContractEvent(source, name, payload) {
    addFeedItem(feedItem(name, payload, source));
    scheduleRefresh(450);
  }

  function detachListeners() {
    for (const entry of state.listeners) {
      try {
        entry.contract.off(entry.name, entry.handler);
      } catch {
        // provider may already be gone
      }
    }
    state.listeners = [];
  }

  function attachListeners() {
    detachListeners();
    if (!state.contracts) return;

    // one wildcard filter per contract instead of one per event: each filter is polled
    // separately, which gets rate limited quickly on public RPC endpoints
    const register = (contract, source, names) => {
      const known = new Set(names);
      const handler = (...args) => {
        const payload = args[args.length - 1];
        const name = payload?.eventName;
        if (!known.has(name)) return;
        handleContractEvent(source, name, payload);
      };
      try {
        contract.on("*", handler);
        state.listeners.push({ contract, name: "*", handler });
      } catch {
        // some providers reject event filters, history still works
      }
    };

    register(state.contracts.ticket, "ticket", TICKET_EVENTS);
    register(state.contracts.market, "market", MARKET_EVENTS);
  }

  async function loadFeedHistory() {
    if (!state.contracts) return;
    state.feed = [];

    try {
      const latest = await state.provider.getBlockNumber();
      const fromBlock = Math.max(0, latest - ACTIVITY_BLOCK_RANGE);
      const jobs = [];

      for (const name of TICKET_EVENTS) {
        jobs.push(
          state.contracts.ticket
            .queryFilter(state.contracts.ticket.filters[name](), fromBlock, "latest")
            .then((logs) => logs.map((log) => ({ name, source: "ticket", log })))
            .catch(() => []),
        );
      }
      for (const name of MARKET_EVENTS) {
        jobs.push(
          state.contracts.market
            .queryFilter(state.contracts.market.filters[name](), fromBlock, "latest")
            .then((logs) => logs.map((log) => ({ name, source: "market", log })))
            .catch(() => []),
        );
      }

      const groups = await Promise.all(jobs);
      const entries = groups
        .flat()
        .sort((a, b) => {
          const blockDiff = Number(a.log.blockNumber) - Number(b.log.blockNumber);
          if (blockDiff !== 0) return blockDiff;
          return Number(a.log.index) - Number(b.log.index);
        })
        .slice(-FEED_LIMIT)
        .reverse()
        .map((entry) => feedItem(entry.name, entry.log, entry.source));

      state.feed = entries;
      renderActivity();
    } catch {
      state.feed = [];
    }
  }

  function setDefaultDates() {
    const start = $("#event-start");
    const end = $("#event-end");
    const nonce = $("#sign-nonce");
    if (!start || !end) return;
    const now = state.chainNow || Math.floor(Date.now() / 1000);
    if (!start.value) start.value = toLocalInput(now + 3600);
    if (!end.value) end.value = toLocalInput(now + 3 * 3600);
    if (nonce && !nonce.value) nonce.value = String(Date.now());
    if (!state.lastPayload) renderPayload();
  }

  function syncVerifierField() {
    const input = $("#event-verifier");
    if (input && !input.value && state.account) input.value = state.account;
  }

  async function initChain() {
    setupContracts();
    await loadFeedHistory();
    attachListeners();
    await refreshAll();
    syncVerifierField();
  }

  async function connectWallet() {
    if (!window.ethereum) {
      showNotice("No injected wallet detected. Install MetaMask to send transactions.", "warn");
      return;
    }

    try {
      const browser = new ethers.BrowserProvider(window.ethereum);
      await browser.send("eth_requestAccounts", []);
      const signer = await browser.getSigner();
      const account = await signer.getAddress();
      const network = await browser.getNetwork();

      state.browser = browser;
      state.signer = signer;
      state.account = account;
      state.walletChainId = network.chainId;
      state.wrongChain = Number(network.chainId) !== Number(state.deployments.chainId);
      state.chainId = BigInt(state.deployments.chainId);

      if (state.wrongChain) {
        state.provider = fallbackProvider();
        state.readOnly = true;
        showNotice(
          `Wallet is on chain ${network.chainId}, but the deployment is on chain ${state.deployments.chainId}. Switch the network to transact.`,
          "warn",
          { label: "Switch network", action: "switch-network" },
        );
      } else {
        state.provider = browser;
        state.readOnly = false;
        hideNotice();
      }

      await initChain();
      renderWallet();
      showStatus("success", "Wallet connected", `${shortAddr(account)} on chain ${network.chainId}`);
    } catch (err) {
      showStatus("error", "Wallet connection failed", describeError(err));
    }
  }

  async function syncWallet() {
    if (!window.ethereum) return;
    let accounts = [];
    try {
      accounts = await window.ethereum.request({ method: "eth_accounts" });
    } catch {
      return;
    }
    if (!accounts || !accounts.length) {
      await disconnectWallet(true);
      return;
    }

    try {
      const browser = new ethers.BrowserProvider(window.ethereum);
      const signer = await browser.getSigner();
      const account = await signer.getAddress();
      const network = await browser.getNetwork();

      state.browser = browser;
      state.signer = signer;
      state.account = account;
      state.walletChainId = network.chainId;
      state.wrongChain = Number(network.chainId) !== Number(state.deployments.chainId);

      if (state.wrongChain) {
        state.provider = fallbackProvider();
        state.readOnly = true;
        showNotice(
          `Wallet is on chain ${network.chainId}, but the deployment is on chain ${state.deployments.chainId}. Switch the network to transact.`,
          "warn",
          { label: "Switch network", action: "switch-network" },
        );
      } else {
        state.provider = browser;
        state.readOnly = false;
        hideNotice();
      }

      await initChain();
      renderWallet();
    } catch (err) {
      showStatus("error", "Wallet refresh failed", describeError(err));
    }
  }

  async function disconnectWallet(silent = false) {
    state.signer = null;
    state.account = "";
    state.browser = null;
    state.walletChainId = 0n;
    state.wrongChain = false;
    state.readOnly = true;
    state.provider = fallbackProvider();
    state.write = null;
    detachListeners();
    state.feed = [];
    await initChain();
    renderWallet();
    if (!silent) showStatus("success", "Disconnected", "Read-only mode is still available.");
  }

  async function switchNetwork() {
    if (!window.ethereum) return;
    const chainIdHex = `0x${Number(state.deployments.chainId).toString(16)}`;
    const params = [
      {
        chainId: chainIdHex,
        chainName: Number(state.deployments.chainId) === 31337 ? "Anvil Local" : `Chain ${state.deployments.chainId}`,
        rpcUrls: [state.deployments.rpcUrl || "http://127.0.0.1:8545"],
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      },
    ];

    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainIdHex }] });
    } catch (err) {
      if (err.code === 4902) {
        await window.ethereum.request({ method: "wallet_addEthereumChain", params });
      } else {
        throw err;
      }
    }
    await syncWallet();
  }

  async function createEvent(form) {
    if (!requireWallet()) return;

    const name = $("#event-name").value.trim();
    const metadataURI = $("#event-metadata").value.trim();
    const faceText = $("#event-face").value.trim();
    const supplyText = $("#event-supply").value.trim();
    const start = fromLocalInput($("#event-start").value);
    const end = fromLocalInput($("#event-end").value);
    let verifier;
    try {
      verifier = ethers.getAddress($("#event-verifier").value.trim());
    } catch {
      showStatus("error", "Invalid verifier", "Enter a valid Ethereum address.");
      return;
    }

    if (!name) {
      showStatus("error", "Missing name", "Give the event a name.");
      return;
    }
    if (start === null || end === null) {
      showStatus("error", "Invalid dates", "Set the start and end date.");
      return;
    }
    if (end <= start) {
      showStatus("error", "Invalid dates", "The end must be after the start.");
      return;
    }
    if (start <= state.chainNow) {
      showStatus("error", "Invalid dates", "The start must be in the future.");
      return;
    }

    let faceValue;
    try {
      faceValue = ethers.parseEther(faceText);
    } catch {
      showStatus("error", "Invalid price", "Enter the face value in ETH.");
      return;
    }
    if (faceValue <= 0n) {
      showStatus("error", "Invalid price", "Face value must be greater than zero.");
      return;
    }

    let maxSupply;
    try {
      maxSupply = BigInt(supplyText);
    } catch {
      showStatus("error", "Invalid supply", "Max supply must be a whole number.");
      return;
    }
    if (maxSupply <= 0n) {
      showStatus("error", "Invalid supply", "Max supply must be greater than zero.");
      return;
    }

    const receipt = await transact("Create event", state.write?.ticket, "createEvent", [
      name,
      metadataURI,
      faceValue,
      maxSupply,
      BigInt(start),
      BigInt(end),
      verifier,
    ]);
    if (receipt) {
      form.reset();
      setDefaultDates();
      syncVerifierField();
    }
  }

  async function signCheckin() {
    if (!requireWallet()) return;
    const select = $("#sign-ticket");
    const id = select?.value;
    if (!id) {
      showStatus("error", "No ticket selected", "Buy a ticket before generating a check-in payload.");
      return;
    }

    const nonceText = $("#sign-nonce").value.trim() || String(Date.now());
    const deadline = fromLocalInput($("#sign-deadline").value);
    if (deadline === null) {
      showStatus("error", "Invalid deadline", "Set the check-in deadline.");
      return;
    }

    let nonce;
    try {
      nonce = toBigInt(nonceText, "Nonce");
    } catch (err) {
      showStatus("error", "Invalid nonce", err.message);
      return;
    }

    setBusy(true);
    showStatus("pending", "Signing check-in...", "Confirm the signature in your wallet.");
    try {
      const entry = ticketById(id);
      const network = await state.provider.getNetwork();
      // EIP-712: the wallet shows event, ticket, holder, nonce and deadline instead of an opaque hash
      const domain = {
        name: "EventTicket",
        version: "1",
        chainId: network.chainId,
        verifyingContract: state.deployments.eventTicket,
      };
      const types = {
        CheckIn: [
          { name: "eventId", type: "uint256" },
          { name: "ticketId", type: "uint256" },
          { name: "holder", type: "address" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint256" },
        ],
      };
      const message = {
        eventId: BigInt(entry?.ticket.eventId ?? (await state.contracts.ticket.getTicket(id)).eventId),
        ticketId: BigInt(id),
        holder: state.account,
        nonce,
        deadline: BigInt(deadline),
      };
      const signature = await state.signer.signTypedData(domain, types, message);
      state.lastPayload = {
        ticketId: String(id),
        nonce: nonce.toString(),
        deadline: String(deadline),
        holder: state.account,
        signature,
      };
      renderPayload();
      showStatus(
        "success",
        "Check-in payload signed",
        `Ticket #${id}. Give the JSON to the verifier for event #${entry?.ticket.eventId ?? "?"}.`,
      );
    } catch (err) {
      showStatus("error", "Signing failed", describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitCheckin() {
    if (!requireWallet()) return;
    const idText = $("#verify-ticket").value.trim();
    const nonceText = $("#verify-nonce").value.trim();
    const deadlineText = $("#verify-deadline").value.trim();
    const signature = $("#verify-signature").value.trim();

    if (!/^0x([0-9a-fA-F]{2})+$/.test(signature)) {
      showStatus("error", "Invalid signature", "A signature is a hex string starting with 0x.");
      return;
    }

    let id;
    let nonce;
    let deadline;
    try {
      id = toBigInt(idText, "Ticket id");
      nonce = toBigInt(nonceText, "Nonce");
      deadline = toBigInt(deadlineText, "Deadline");
    } catch (err) {
      showStatus("error", "Invalid payload", err.message);
      return;
    }

    await transact("Check-in", state.write?.ticket, "checkIn", [id, nonce, deadline, signature]);
  }

  function fillVerifierForm() {
    if (!state.lastPayload) return;
    $("#verify-ticket").value = state.lastPayload.ticketId;
    $("#verify-nonce").value = state.lastPayload.nonce;
    $("#verify-deadline").value = state.lastPayload.deadline;
    $("#verify-signature").value = state.lastPayload.signature;
    renderVerifierHint();
    $("#verify-ticket").focus();
    showStatus("success", "Payload loaded", "Submit it from the event verifier account.");
  }

  async function listTicket(id) {
    if (!requireWallet()) return;
    const input = document.querySelector(`[data-price="${id}"]`);
    let price;
    try {
      price = ethers.parseEther(String(input?.value || "").trim());
    } catch {
      showStatus("error", "Invalid price", "Enter a resale price in ETH.");
      return;
    }
    const entry = ticketById(id);
    if (entry && price > entry.cap) {
      showStatus("error", "Above the cap", `Resale is capped at ${formatEth(entry.cap)} ETH.`);
      return;
    }
    await transact("List ticket", state.write?.market, "list", [BigInt(id), price]);
  }

  async function updateListing(id) {
    if (!requireWallet()) return;
    const input = document.querySelector(`[data-price="${id}"]`);
    let price;
    try {
      price = ethers.parseEther(String(input?.value || "").trim());
    } catch {
      showStatus("error", "Invalid price", "Enter a resale price in ETH.");
      return;
    }
    const entry = ticketById(id);
    if (entry && price > entry.cap) {
      showStatus("error", "Above the cap", `Resale is capped at ${formatEth(entry.cap)} ETH.`);
      return;
    }
    await transact("Update listing", state.write?.market, "updateListing", [BigInt(id), price]);
  }

  function bindEvents() {
    document.addEventListener("click", (event) => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      const action = target.dataset.action;
      const id = target.dataset.id;

      if (action === "close-status") {
        $("#tx-status").hidden = true;
        return;
      }
      if (state.busy) return;

      const run = (fn) => {
        Promise.resolve()
          .then(fn)
          .catch((err) => showStatus("error", "Action failed", describeError(err)));
      };

      switch (action) {
        case "connect":
          run(connectWallet);
          break;
        case "disconnect":
          run(() => disconnectWallet(false));
          break;
        case "switch-network":
          run(switchNetwork);
          break;
        case "refresh":
          run(refreshAll);
          break;
        case "copy-address":
          run(() => copyText(state.account));
          break;
        case "copy-payload":
          run(() => copyText(JSON.stringify(state.lastPayload || {}, null, 2)));
          break;
        case "use-payload":
          fillVerifierForm();
          break;
        case "buy-ticket": {
          const entry = eventById(id);
          if (!entry) break;
          run(() =>
            transact("Buy ticket", state.write?.ticket, "buyTicket", [BigInt(id)], {
              value: entry.info.faceValue,
            }),
          );
          break;
        }
        case "cancel-event":
          run(() => transact("Cancel event", state.write?.ticket, "cancelEvent", [BigInt(id)]));
          break;
        case "withdraw-event":
          run(() =>
            transact("Withdraw proceeds", state.write?.ticket, "withdrawEventProceeds", [BigInt(id)]),
          );
          break;
        case "claim-refund":
          run(() => transact("Claim refund", state.write?.ticket, "claimRefund", [BigInt(id)]));
          break;
        case "list-ticket":
          run(() => listTicket(id));
          break;
        case "update-listing":
          run(() => updateListing(id));
          break;
        case "cancel-listing":
          run(() => transact("Cancel listing", state.write?.market, "cancelListing", [BigInt(id)]));
          break;
        case "buy-listing": {
          const entry = ticketById(id);
          if (!entry?.listing) break;
          run(() =>
            transact("Buy listing", state.write?.market, "buy", [BigInt(id)], {
              value: entry.listing.price,
            }),
          );
          break;
        }
        case "withdraw-proceeds":
          run(() => transact("Withdraw proceeds", state.write?.market, "withdrawProceeds", []));
          break;
        case "transfer-ownership": {
          const which = target.dataset.target;
          const input = $(`#owner-input-${which}`);
          const next = input?.value.trim();
          if (!ethers.isAddress(next || "")) {
            showStatus("error", "Transfer ownership failed", "Enter a valid address (0x...).");
            break;
          }
          run(() =>
            transact(
              `Propose ownership of the ${which === "market" ? "marketplace" : "ticket contract"}`,
              state.write?.[which],
              "transferOwnership",
              [next],
            ),
          );
          break;
        }
        case "accept-ownership": {
          const which = target.dataset.target;
          run(() =>
            transact(
              `Accept ownership of the ${which === "market" ? "marketplace" : "ticket contract"}`,
              state.write?.[which],
              "acceptOwnership",
              [],
            ),
          );
          break;
        }
        case "withdraw-fees":
          run(() => transact("Withdraw fees", state.write?.market, "withdrawFees", []));
          break;
        case "select-sign": {
          const select = $("#sign-ticket");
          if (!select) break;
          state.signTicketId = String(id);
          state.lastSignTicket = "";
          select.value = String(id);
          select.dispatchEvent(new Event("change", { bubbles: true }));
          $("#checkin").scrollIntoView({ behavior: "smooth", block: "start" });
          break;
        }
        default:
          break;
      }
    });

    $("#sign-ticket")?.addEventListener("change", (event) => {
      state.signTicketId = event.target.value;
      state.lastSignTicket = "";
      const entry = ticketById(state.signTicketId);
      if (entry?.event?.info) {
        $("#sign-deadline").value = toLocalInput(entry.event.info.endTime);
        $("#sign-nonce").value = String(Date.now());
      }
    });

    $("#verify-ticket")?.addEventListener("input", renderVerifierHint);

    $("#create-event")?.addEventListener("submit", (event) => {
      event.preventDefault();
      if (state.busy) return;
      createEvent(event.target).catch((err) => showStatus("error", "Create event failed", describeError(err)));
    });

    $("#sign-form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      if (state.busy) return;
      signCheckin().catch((err) => showStatus("error", "Signing failed", describeError(err)));
    });

    $("#verify-form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      if (state.busy) return;
      submitCheckin().catch((err) => showStatus("error", "Check-in failed", describeError(err)));
    });

    if (window.ethereum) {
      window.ethereum.on?.("accountsChanged", () => syncWallet());
      window.ethereum.on?.("chainChanged", () => syncWallet());
    }
  }

  async function boot() {
    bindEvents();

    try {
      const response = await fetch("deployments.json", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      state.deployments = await response.json();
    } catch (err) {
      showNotice(
        `web/deployments.json is missing or unreadable (${err.message}). Run the deploy script and reload.`,
        "bad",
      );
      renderAll();
      return;
    }

    if (!window.ethers) {
      showNotice("ethers.js did not load. Run npm run web so the vendor bundle is copied.", "bad");
      renderAll();
      return;
    }

    state.chainId = BigInt(state.deployments.chainId);
    state.provider = fallbackProvider();
    state.readOnly = true;
    state.feeRecipient = state.deployments.feeRecipient || "";
    state.feeBps = Number(state.deployments.feeBps || 0);

    setupContracts();
    renderAll();
    await loadFeedHistory();
    attachListeners();
    await refreshAll();
    setDefaultDates();
    if (!window.ethereum) {
      showNotice("Read-only mode. Install MetaMask to send transactions.", "info");
    }
  }

  boot().catch((err) => {
    showStatus("error", "App failed to start", describeError(err));
  });
})();
