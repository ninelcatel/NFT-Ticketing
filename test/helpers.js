const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const PRICE = ethers.parseEther("0.01");
const FEE_BPS = 500;

async function deployFixture() {
  const [owner, buyer, buyer2, verifier, feeRecipient] = await ethers.getSigners();

  const Ticket = await ethers.getContractFactory("EventTicket");
  const ticket = await Ticket.deploy(owner.address);
  await ticket.waitForDeployment();

  const Market = await ethers.getContractFactory("TicketMarketplace");
  const market = await Market.deploy(
    await ticket.getAddress(),
    owner.address,
    feeRecipient.address,
    FEE_BPS
  );
  await market.waitForDeployment();
  await ticket.setMarketplace(await market.getAddress());

  return { ticket, market, owner, buyer, buyer2, verifier, feeRecipient };
}

async function createEvent(ticket, verifier, opts = {}) {
  const now = await time.latest();
  const start = opts.start ?? now + 1000;
  const end = opts.end ?? start + 3600;
  const tx = await ticket.createEvent(
    opts.name ?? "Concert",
    opts.metadataURI ?? "ipfs://bafy-test/event.json",
    opts.faceValue ?? PRICE,
    opts.maxSupply ?? 3,
    start,
    end,
    opts.verifier ?? verifier.address
  );
  await tx.wait();
  const eventId = await ticket.eventCount();
  return { start, end, eventId };
}

const CHECKIN_TYPES = {
  CheckIn: [
    { name: "eventId", type: "uint256" },
    { name: "ticketId", type: "uint256" },
    { name: "holder", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

async function checkinDomain(ticket, chainId) {
  return {
    name: "EventTicket",
    version: "1",
    chainId: chainId ?? (await ethers.provider.getNetwork()).chainId,
    verifyingContract: await ticket.getAddress(),
  };
}

// EIP-712 payload for a ticket check-in, built from the on-chain ticket data
async function checkinMessage(ticket, holderAddress, ticketId, nonce, deadline) {
  const { eventId } = await ticket.getTicket(ticketId);
  return { eventId, ticketId, holder: holderAddress, nonce, deadline };
}

// the holder signs the typed data, optionally with a forged domain for negative tests
async function signCheckin(ticket, holder, ticketId, nonce, deadline, overrides = {}) {
  const domain = { ...(await checkinDomain(ticket)), ...overrides };
  const message = await checkinMessage(ticket, overrides.holder ?? holder.address, ticketId, nonce, deadline);
  return holder.signTypedData(domain, CHECKIN_TYPES, message);
}

module.exports = { PRICE, FEE_BPS, deployFixture, createEvent, signCheckin, checkinDomain, checkinMessage, CHECKIN_TYPES };