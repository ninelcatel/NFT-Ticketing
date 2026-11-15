const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { PRICE, deployFixture, createEvent, signCheckin } = require("./helpers");

describe("Gas report", function () {
  it("keeps core operations under expected limits", async function () {
    const { ticket, market, owner, buyer, buyer2, verifier } = await deployFixture();
    const now = await time.latest();
    const createReceipt = await (
      await ticket.createEvent("Gas", "ipfs://bafy-test/event.json", PRICE, 5, now + 1000, now + 4600, verifier.address)
    ).wait();
    const eventId = await ticket.eventCount();
    const start = now + 1000;

    const buyReceipt = await (
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE })
    ).wait();

    const listReceipt = await (await market.connect(buyer).list(1, PRICE)).wait();
    const updateReceipt = await (await market.connect(buyer).updateListing(1, PRICE / 2n)).wait();
    const cancelListingReceipt = await (await market.connect(buyer).cancelListing(1)).wait();
    await (await market.connect(buyer).list(1, PRICE)).wait();
    const resaleReceipt = await (
      await market.connect(buyer2).buy(1, { value: PRICE })
    ).wait();
    const proceedsReceipt = await (await market.connect(buyer).withdrawProceeds()).wait();
    const feesReceipt = await (await market.connect(owner).withdrawFees()).wait();

    await ticket.connect(buyer2).buyTicket(eventId, { value: PRICE });

    await time.increaseTo(start);
    const deadline = start + 3000;
    const signature = await signCheckin(ticket, buyer2, 2, 1, deadline);
    const checkinReceipt = await (
      await ticket.connect(verifier).checkIn(2, 1, deadline, signature)
    ).wait();

    const { eventId: cancelledId } = await createEvent(ticket, verifier);
    await ticket.connect(buyer).buyTicket(cancelledId, { value: PRICE });
    await ticket.cancelEvent(cancelledId);
    const refundReceipt = await (await ticket.connect(buyer).claimRefund(3)).wait();

    await time.increaseTo(start + 3601);
    const withdrawEventReceipt = await (await ticket.connect(owner).withdrawEventProceeds(eventId)).wait();

    const rows = [
      ["createEvent", createReceipt.gasUsed, 400_000n],
      ["buyTicket", buyReceipt.gasUsed, 400_000n],
      ["list", listReceipt.gasUsed, 200_000n],
      ["updateListing", updateReceipt.gasUsed, 100_000n],
      ["cancelListing", cancelListingReceipt.gasUsed, 100_000n],
      ["resale buy", resaleReceipt.gasUsed, 300_000n],
      ["withdrawProceeds", proceedsReceipt.gasUsed, 100_000n],
      ["withdrawFees", feesReceipt.gasUsed, 100_000n],
      ["withdrawEventProceeds", withdrawEventReceipt.gasUsed, 100_000n],
      ["checkIn", checkinReceipt.gasUsed, 250_000n],
      ["claimRefund", refundReceipt.gasUsed, 200_000n],
    ];

    for (const [name, gas, cap] of rows) {
      console.log(`    ${name}: ${gas}`);
      expect(gas, name).to.be.lessThan(cap);
    }
  });
});