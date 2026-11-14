const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { PRICE, deployFixture, createEvent, signCheckin } = require("./helpers");

describe("Gas report", function () {
  it("keeps core operations under expected limits", async function () {
    const { ticket, market, buyer, buyer2, verifier } = await deployFixture();
    const { eventId, start } = await createEvent(ticket, verifier, { maxSupply: 5 });

    const buyReceipt = await (
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE })
    ).wait();

    const listReceipt = await (await market.connect(buyer).list(1, PRICE)).wait();
    const resaleReceipt = await (
      await market.connect(buyer2).buy(1, { value: PRICE })
    ).wait();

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

    const rows = [
      ["buyTicket", buyReceipt.gasUsed, 400_000n],
      ["list", listReceipt.gasUsed, 200_000n],
      ["resale buy", resaleReceipt.gasUsed, 300_000n],
      ["checkIn", checkinReceipt.gasUsed, 250_000n],
      ["claimRefund", refundReceipt.gasUsed, 200_000n],
    ];

    for (const [name, gas, cap] of rows) {
      console.log(`    ${name}: ${gas}`);
      expect(gas, name).to.be.lessThan(cap);
    }
  });
});