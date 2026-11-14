const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const deploymentsFile = path.join(__dirname, "..", "web", "deployments.json");

async function main() {
  if (!fs.existsSync(deploymentsFile)) {
    throw new Error("web/deployments.json is missing. Run the deploy script first.");
  }

  const d = JSON.parse(fs.readFileSync(deploymentsFile, "utf8"));
  const rpcUrl = process.env.RPC_URL || d.rpcUrl || "http://127.0.0.1:8545";
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const network = await provider.getNetwork();

  if (Number(network.chainId) !== Number(d.chainId)) {
    throw new Error(`RPC is on chain ${network.chainId}, deployment is chain ${d.chainId}`);
  }
  if (Number(network.chainId) !== 31337) {
    throw new Error("seed is meant for the local Anvil chain 31337");
  }

  const ticket = new ethers.Contract(d.eventTicket, d.abi.eventTicket, provider);
  const market = new ethers.Contract(d.marketplace, d.abi.marketplace, provider);

  const existing = await ticket.eventCount();
  if (existing > 0n && !process.env.SEED_FORCE) {
    console.log(`chain already has ${existing} event(s), skipping. Set SEED_FORCE=1 to add more.`);
    return;
  }

  const owner = await provider.getSigner(0);
  const buyer = await provider.getSigner(1);
  const buyer2 = await provider.getSigner(2);
  const verifier = await provider.getSigner(3);
  const verifierAddress = await verifier.getAddress();
  const now = (await provider.getBlock("latest")).timestamp;
  const price = ethers.parseEther("0.01");

  const send = async (label, txPromise) => {
    const tx = await txPromise;
    const receipt = await tx.wait();
    console.log(`${label.padEnd(26)} block ${receipt.blockNumber}, gas ${receipt.gasUsed}`);
    return receipt;
  };

  await send(
    "create opening night",
    ticket.connect(owner).createEvent(
      "Opening night",
      "ipfs://bafy-demo/opening-night.json",
      price,
      3,
      now + 3600,
      now + 4 * 3600,
      verifierAddress,
    ),
  );
  const event1 = await ticket.eventCount();

  const firstTicket = await ticket.nextTicketId();
  await send("buy ticket A", ticket.connect(buyer).buyTicket(event1, { value: price }));
  const secondTicket = await ticket.nextTicketId();
  await send("buy ticket B", ticket.connect(buyer).buyTicket(event1, { value: price }));

  await send("list ticket A", market.connect(buyer).list(firstTicket, price));
  await send("resell ticket A", market.connect(buyer2).buy(firstTicket, { value: price }));

  await send(
    "create cancelled show",
    ticket.connect(owner).createEvent(
      "Cancelled matinee",
      "",
      ethers.parseEther("0.005"),
      2,
      now + 3600,
      now + 3 * 3600,
      verifierAddress,
    ),
  );
  const event2 = await ticket.eventCount();
  const refundTicket = await ticket.nextTicketId();
  await send(
    "buy refund ticket",
    ticket.connect(buyer).buyTicket(event2, { value: ethers.parseEther("0.005") }),
  );
  await send("cancel event 2", ticket.connect(owner).cancelEvent(event2));

  await send(
    "create doors-soon show",
    ticket.connect(owner).createEvent(
      "Doors soon",
      "",
      ethers.parseEther("0.005"),
      5,
      now + 300,
      now + 4 * 3600,
      verifierAddress,
    ),
  );
  const event3 = await ticket.eventCount();
  const checkinTicket = await ticket.nextTicketId();
  await send(
    "buy check-in ticket",
    ticket.connect(buyer).buyTicket(event3, { value: ethers.parseEther("0.005") }),
  );

  console.log("");
  console.log("seeded local demo");
  console.log(`opening night:  event ${event1}, listed/resold ticket ${firstTicket}`);
  console.log(`buyer ticket:   ticket ${secondTicket} owned by ${await buyer.getAddress()}`);
  console.log(`refund demo:    event ${event2}, refundable ticket ${refundTicket}`);
  console.log(`check-in demo:  event ${event3}, ticket ${checkinTicket}, verifier ${verifierAddress}`);
  console.log("the check-in event opens in about 5 minutes");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
