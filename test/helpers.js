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

async function signCheckin(ticket, holder, ticketId, nonce, deadline) {
  const digest = await ticket.checkinDigest(ticketId, nonce, deadline);
  return holder.signMessage(ethers.getBytes(digest));
}

module.exports = { PRICE, FEE_BPS, deployFixture, createEvent, signCheckin };