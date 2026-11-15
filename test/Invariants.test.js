const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { PRICE, deployFixture, createEvent } = require("./helpers");

// small seeded PRNG (mulberry32) so a failing sequence can be replayed
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// random sequences of valid and invalid operations; after every step the
// money invariants must hold, whatever reverted or succeeded
describe("Invariants (randomised sequences)", function () {
  this.timeout(180000);

  const SEEDS = (process.env.FUZZ_SEEDS || "1,2,3").split(",").map(Number);
  const STEPS = Number(process.env.FUZZ_STEPS || 40);

  for (const seed of SEEDS) {
    it(`keeps escrow and marketplace solvent (seed ${seed})`, async function () {
      const rand = rng(seed);
      const pick = (arr) => arr[Math.floor(rand() * arr.length)];

      const { ticket, market, owner, buyer, buyer2, verifier } = await deployFixture();
      const users = [owner, buyer, buyer2, verifier];
      const ticketAddr = await ticket.getAddress();
      const marketAddr = await market.getAddress();

      const events = [];
      for (let i = 0; i < 2; i++) {
        const faceValue = PRICE * BigInt(i + 1);
        const { eventId, start, end } = await createEvent(ticket, verifier, { maxSupply: 12, faceValue });
        events.push({ eventId, start, end, faceValue, cancelled: false });
      }

      const holders = {}; // ticketId -> current owner signer
      const faceOf = {}; // ticketId -> face value
      const listed = new Set();
      let lastId = 0;

      const stats = { ok: 0, reverted: 0 };
      async function attempt(promise) {
        try {
          await (await promise).wait();
          stats.ok += 1;
          return true;
        } catch {
          stats.reverted += 1;
          return false; // an invalid random operation is expected to revert
        }
      }

      // mostly the real holder (so operations succeed), sometimes a random account (must revert)
      const actorFor = (id) => (rand() < 0.8 ? holders[id] : pick(users));

      async function checkInvariants(label) {
        let pending = await market.pendingFees();
        for (const u of users) pending += await market.pendingProceeds(u.address);
        expect(await ethers.provider.getBalance(marketAddr), `market solvency after ${label}`).to.equal(pending);

        let escrow = 0n;
        for (const e of events) escrow += await ticket.eventBalance(e.eventId);
        expect(await ethers.provider.getBalance(ticketAddr), `escrow after ${label}`).to.equal(escrow);

        expect(await market.feeBps()).to.be.lte(1000);
        for (const id of listed) {
          const l = await market.getListing(id);
          if (l.active) {
            expect(l.price, `listing ${id} above face value`).to.be.lte(faceOf[id]);
            expect(l.feeBps).to.be.lte(1000);
          }
        }
      }

      for (let step = 0; step < STEPS; step++) {
        const op = Math.floor(rand() * 9);
        const user = pick(users);
        const ev = pick(events);
        let label = `step ${step} op ${op}`;

        if (op <= 2) {
          // buy a primary ticket (sometimes with the wrong price)
          const value = rand() < 0.15 ? ev.faceValue + 1n : ev.faceValue;
          if (await attempt(ticket.connect(user).buyTicket(ev.eventId, { value }))) {
            lastId += 1;
            holders[lastId] = user;
            faceOf[lastId] = ev.faceValue;
          }
        } else if (op === 3 && lastId > 0) {
          const id = 1 + Math.floor(rand() * lastId);
          const price = rand() < 0.2 ? faceOf[id] + 1n : (faceOf[id] * BigInt(1 + Math.floor(rand() * 10))) / 10n;
          if (await attempt(market.connect(actorFor(id)).list(id, price))) listed.add(id);
          label += " list";
        } else if (op === 4 && listed.size > 0 && rand() < 0.3) {
          const id = pick([...listed]);
          await attempt(market.connect(actorFor(id)).cancelListing(id));
          label += " cancelListing";
        } else if (op === 4 && listed.size > 0) {
          const id = pick([...listed]);
          const price = (faceOf[id] * BigInt(1 + Math.floor(rand() * 10))) / 10n;
          await attempt(market.connect(actorFor(id)).updateListing(id, price));
          label += " update";
        } else if (op === 5 && listed.size > 0) {
          const id = pick([...listed]);
          const l = await market.getListing(id);
          const buyerSigner = pick(users);
          if (l.active && (await attempt(market.connect(buyerSigner).buy(id, { value: l.price })))) {
            holders[id] = buyerSigner;
          }
          label += " resale";
        } else if (op === 6) {
          await attempt(market.connect(pick(users)).withdrawProceeds());
          await attempt(market.connect(owner).withdrawFees());
          label += " withdraw";
        } else if (op === 7) {
          await attempt(market.connect(owner).setFee(Math.floor(rand() * 1200)));
          label += " setFee";
        } else if (op === 8) {
          if (rand() < 0.1 && !ev.cancelled) {
            if (await attempt(ticket.connect(owner).cancelEvent(ev.eventId))) ev.cancelled = true;
            label += " cancel";
          } else if (lastId > 0) {
            const id = 1 + Math.floor(rand() * lastId);
            await attempt(ticket.connect(actorFor(id)).claimRefund(id));
            label += " refund";
          }
        }

        await checkInvariants(label);
      }

      // end of the sequence: let the events finish and drain everything
      await time.increaseTo(Math.max(...events.map((e) => e.end)) + 1);
      for (const e of events) {
        await attempt(ticket.connect(owner).withdrawEventProceeds(e.eventId));
        await checkInvariants(`withdrawEventProceeds ${e.eventId}`);
      }
      for (const u of users) await attempt(market.connect(u).withdrawProceeds());
      await attempt(market.connect(owner).withdrawFees());
      await checkInvariants("final drain");

      expect(await ethers.provider.getBalance(marketAddr)).to.equal(0n);
      // after the event ended every non-cancelled event holds nothing; cancelled ones hold only unclaimed refunds
      for (const e of events) {
        if (!e.cancelled) expect(await ticket.eventBalance(e.eventId)).to.equal(0n);
      }
      // the run must exercise real state changes, not only reverts
      expect(stats.ok, "successful operations").to.be.gt(STEPS / 4);
      expect(lastId, "tickets sold").to.be.gt(0);
      if (process.env.FUZZ_VERBOSE) console.log(`      seed ${seed}: ${JSON.stringify(stats)}, tickets ${lastId}, listings ${listed.size}`);
    });
  }
});
