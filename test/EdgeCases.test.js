const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { PRICE, FEE_BPS, deployFixture, createEvent, signCheckin } = require("./helpers");

// Edge cases found while auditing the contracts: boundary checks plus the behaviours the
// hardening changes fixed (fee snapshot, ownership safety). "documents" marks intended behaviour.
describe("Edge cases", function () {
  let ticket, market, owner, buyer, buyer2, verifier, feeRecipient;

  beforeEach(async function () {
    ({ ticket, market, owner, buyer, buyer2, verifier, feeRecipient } = await deployFixture());
  });

  describe("time boundaries", function () {
    it("closes sales and resale exactly at startTime", async function () {
      const { eventId, start } = await createEvent(ticket, verifier, { maxSupply: 5 });
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });

      await time.setNextBlockTimestamp(start - 1);
      await market.connect(buyer).list(1, PRICE);

      await time.setNextBlockTimestamp(start);
      await expect(ticket.connect(buyer2).buyTicket(eventId, { value: PRICE })).to.be.revertedWithCustomError(
        ticket,
        "EventNotActive"
      );
      await expect(market.connect(buyer2).buy(1, { value: PRICE })).to.be.revertedWithCustomError(
        market,
        "TicketNotResellable"
      );
    });

    it("keeps proceeds locked through endTime and closes check-in one second later", async function () {
      const { eventId, end } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });

      const deadline = end + 100;
      const signature = await signCheckin(ticket, buyer, 1, 1, deadline);

      await time.setNextBlockTimestamp(end);
      await expect(ticket.withdrawEventProceeds(eventId)).to.be.revertedWithCustomError(ticket, "EventNotEnded");
      await time.setNextBlockTimestamp(end + 1);
      await expect(ticket.connect(verifier).checkIn(1, 1, deadline, signature)).to.be.revertedWithCustomError(
        ticket,
        "EventNotActive"
      );
      await expect(ticket.withdrawEventProceeds(eventId)).to.changeEtherBalance(owner, PRICE);
    });

    it("accepts check-in at exactly endTime", async function () {
      const { eventId, end } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      const deadline = end + 100;
      const signature = await signCheckin(ticket, buyer, 1, 1, deadline);

      await time.setNextBlockTimestamp(end);
      await expect(ticket.connect(verifier).checkIn(1, 1, deadline, signature)).to.emit(ticket, "TicketCheckedIn");
    });
  });

  describe("marketplace", function () {
    it("keeps its ETH balance equal to pending proceeds plus pending fees", async function () {
      const { eventId } = await createEvent(ticket, verifier, { maxSupply: 5 });
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      const half = PRICE / 2n;

      await market.connect(buyer).list(1, PRICE);
      await market.connect(buyer).list(2, half);
      await market.connect(buyer2).buy(1, { value: PRICE });
      await market.connect(buyer2).buy(2, { value: half });

      const check = async () => {
        const pending =
          (await market.pendingProceeds(buyer.address)) +
          (await market.pendingProceeds(buyer2.address)) +
          (await market.pendingFees());
        expect(await ethers.provider.getBalance(await market.getAddress())).to.equal(pending);
      };

      await check();
      await market.connect(buyer).withdrawProceeds();
      await check();
      await market.withdrawFees();
      await check();
      expect(await ethers.provider.getBalance(await market.getAddress())).to.equal(0n);
    });

    it("keeps the fee seen at listing time when the owner raises it afterwards", async function () {
      const { eventId } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      await market.connect(buyer).list(1, PRICE);

      await market.setFee(1000); // owner raises the fee from 5% to the 10% maximum after the listing
      await market.connect(buyer2).buy(1, { value: PRICE });

      expect((await market.getListing(1)).feeBps).to.equal(FEE_BPS);
      expect(await market.pendingProceeds(buyer.address)).to.equal(PRICE - (PRICE * BigInt(FEE_BPS)) / 10_000n);
      expect(await market.pendingFees()).to.equal((PRICE * BigInt(FEE_BPS)) / 10_000n);
    });

    it("applies a lower fee when the owner cuts it after the listing", async function () {
      const { eventId } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      await market.connect(buyer).list(1, PRICE);

      await market.setFee(100);
      await market.connect(buyer2).buy(1, { value: PRICE });

      expect(await market.pendingFees()).to.equal((PRICE * 100n) / 10_000n);
    });

    it("does not let updateListing re-snapshot a higher fee", async function () {
      const { eventId } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      await market.connect(buyer).list(1, PRICE);

      await market.setFee(1000);
      await market.connect(buyer).updateListing(1, PRICE / 2n);
      expect((await market.getListing(1)).feeBps).to.equal(FEE_BPS);
    });

    it("rounds the fee down to zero on tiny prices instead of reverting", async function () {
      const { eventId } = await createEvent(ticket, verifier, { faceValue: 10n });
      await ticket.connect(buyer).buyTicket(eventId, { value: 10n });
      await market.connect(buyer).list(1, 10n);
      await market.connect(buyer2).buy(1, { value: 10n });

      expect(await market.pendingFees()).to.equal(0n);
      expect(await market.pendingProceeds(buyer.address)).to.equal(10n);
    });

    it("lets a seller buy their own listing without changing ownership or losing more than the fee", async function () {
      const { eventId } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      await market.connect(buyer).list(1, PRICE);
      await market.connect(buyer).buy(1, { value: PRICE });

      expect(await ticket.ownerOf(1)).to.equal(buyer.address);
      expect(await market.pendingProceeds(buyer.address)).to.equal(PRICE - (PRICE * BigInt(FEE_BPS)) / 10_000n);
    });
  });

  describe("refunds", function () {
    it("documents that a refund pays face value to the current holder, whatever they paid on resale", async function () {
      const { eventId } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      const cheap = PRICE / 10n;
      await market.connect(buyer).list(1, cheap);
      await market.connect(buyer2).buy(1, { value: cheap });

      await ticket.cancelEvent(eventId);
      await expect(ticket.connect(buyer2).claimRefund(1)).to.changeEtherBalance(buyer2, PRICE);
      expect(await ticket.eventBalance(eventId)).to.equal(0n);
    });

    it("cannot sell a ticket that was refunded while it still had an active listing", async function () {
      const { eventId } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      await market.connect(buyer).list(1, PRICE);

      await ticket.cancelEvent(eventId);
      await ticket.connect(buyer).claimRefund(1);

      await expect(market.connect(buyer2).buy(1, { value: PRICE })).to.be.reverted;
      await market.connect(buyer).cancelListing(1); // seller can still clean the stale listing
      expect((await market.getListing(1)).active).to.equal(false);
    });
  });

  describe("ownership", function () {
    it("refuses to renounce ownership so escrowed proceeds cannot be locked", async function () {
      await expect(ticket.renounceOwnership()).to.be.revertedWithCustomError(ticket, "RenounceDisabled");
      await expect(market.renounceOwnership()).to.be.revertedWithCustomError(market, "RenounceDisabled");
      expect(await ticket.owner()).to.equal(owner.address);
    });

    it("only lets the owner call renounceOwnership", async function () {
      await expect(ticket.connect(buyer).renounceOwnership()).to.be.revertedWithCustomError(
        ticket,
        "OwnableUnauthorizedAccount"
      );
    });

    it("needs the new owner to accept, so a mistyped address cannot take control", async function () {
      await ticket.transferOwnership(buyer2.address);
      expect(await ticket.owner()).to.equal(owner.address);
      expect(await ticket.pendingOwner()).to.equal(buyer2.address);

      await expect(ticket.connect(buyer).acceptOwnership()).to.be.revertedWithCustomError(
        ticket,
        "OwnableUnauthorizedAccount"
      );
      await ticket.connect(buyer2).acceptOwnership();
      expect(await ticket.owner()).to.equal(buyer2.address);
    });

    it("lets the new owner withdraw proceeds of events created by the previous owner", async function () {
      const { eventId, end } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });

      await ticket.transferOwnership(buyer2.address);
      await ticket.connect(buyer2).acceptOwnership();
      await time.increaseTo(end + 1);

      await expect(ticket.connect(buyer2).withdrawEventProceeds(eventId)).to.changeEtherBalance(buyer2, PRICE);
    });
  });
});
