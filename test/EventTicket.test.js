const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { PRICE, deployFixture, createEvent } = require("./helpers");

describe("EventTicket", function () {
  let ticket, market, owner, buyer, buyer2, verifier, feeRecipient;

  beforeEach(async function () {
    ({ ticket, market, owner, buyer, buyer2, verifier, feeRecipient } = await deployFixture());
  });

  describe("createEvent", function () {
    it("stores event data and emits EventCreated", async function () {
      const now = await time.latest();
      const start = now + 1000;
      const end = start + 3600;

      await expect(
        ticket.createEvent("Concert", "ipfs://cid/event.json", PRICE, 3, start, end, verifier.address)
      )
        .to.emit(ticket, "EventCreated")
        .withArgs(1n, owner.address, "Concert", PRICE, 3n, start, end, "ipfs://cid/event.json");

      const ev = await ticket.getEventInfo(1);
      expect(ev.organizer).to.equal(owner.address);
      expect(ev.faceValue).to.equal(PRICE);
      expect(ev.maxSupply).to.equal(3n);
      expect(ev.sold).to.equal(0n);
      expect(ev.startTime).to.equal(BigInt(start));
      expect(ev.endTime).to.equal(BigInt(end));
      expect(ev.verifier).to.equal(verifier.address);
      expect(ev.cancelled).to.equal(false);
      expect(ev.name).to.equal("Concert");
      expect(ev.metadataURI).to.equal("ipfs://cid/event.json");
      expect(await ticket.eventCount()).to.equal(1n);
    });

    it("increments event ids", async function () {
      await createEvent(ticket, verifier);
      await createEvent(ticket, verifier, { name: "Second" });
      expect(await ticket.eventCount()).to.equal(2n);
      expect((await ticket.getEventInfo(2)).name).to.equal("Second");
    });

    it("rejects invalid parameters and non-owner calls", async function () {
      const now = await time.latest();
      await expect(
        ticket.createEvent("X", "", 0, 3, now + 100, now + 200, verifier.address)
      ).to.be.revertedWithCustomError(ticket, "InvalidPrice");

      await expect(
        ticket.createEvent("X", "", PRICE, 0, now + 100, now + 200, verifier.address)
      ).to.be.revertedWithCustomError(ticket, "InvalidSupply");

      await expect(
        ticket.createEvent("X", "", PRICE, 3, now - 10, now + 200, verifier.address)
      ).to.be.revertedWithCustomError(ticket, "InvalidEventWindow");

      await expect(
        ticket.createEvent("X", "", PRICE, 3, now + 100, now + 50, verifier.address)
      ).to.be.revertedWithCustomError(ticket, "InvalidEventWindow");

      await expect(
        ticket.createEvent("X", "", PRICE, 3, now + 100, now + 200, ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(ticket, "ZeroAddress");

      await expect(
        ticket.connect(buyer).createEvent("X", "", PRICE, 3, now + 100, now + 200, verifier.address)
      ).to.be.revertedWithCustomError(ticket, "OwnableUnauthorizedAccount");
    });
  });

  describe("buyTicket", function () {
    it("mints a ticket at face value", async function () {
      const { eventId } = await createEvent(ticket, verifier);

      await expect(ticket.connect(buyer).buyTicket(eventId, { value: PRICE }))
        .to.emit(ticket, "TicketPurchased")
        .withArgs(eventId, 1n, buyer.address, PRICE)
        .and.to.emit(ticket, "Transfer")
        .withArgs(ethers.ZeroAddress, buyer.address, 1n);

      expect(await ticket.ownerOf(1)).to.equal(buyer.address);
      expect(await ticket.balanceOf(buyer.address)).to.equal(1n);
      expect(await ticket.eventBalance(eventId)).to.equal(PRICE);
      expect((await ticket.getEventInfo(eventId)).sold).to.equal(1n);
      expect(await ticket.tokenURI(1)).to.equal("ipfs://bafy-test/event.json");
    });

    it("rejects wrong payment, sold out and late purchases", async function () {
      const { eventId } = await createEvent(ticket, verifier, { maxSupply: 1 });

      await expect(
        ticket.connect(buyer).buyTicket(eventId, { value: PRICE - 1n })
      ).to.be.revertedWithCustomError(ticket, "WrongPrice");

      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      await expect(
        ticket.connect(buyer2).buyTicket(eventId, { value: PRICE })
      ).to.be.revertedWithCustomError(ticket, "SoldOut");

      const { eventId: lateId } = await createEvent(ticket, verifier);
      const ev = await ticket.getEventInfo(lateId);
      await time.increaseTo(ev.startTime);
      await expect(
        ticket.connect(buyer).buyTicket(lateId, { value: PRICE })
      ).to.be.revertedWithCustomError(ticket, "EventNotActive");
    });

    it("reverts for unknown event", async function () {
      await expect(
        ticket.connect(buyer).buyTicket(99, { value: PRICE })
      ).to.be.revertedWithCustomError(ticket, "EventNotFound");
    });
  });

  describe("transfers and resale cap", function () {
    it("blocks direct transfers and approvals outside the marketplace", async function () {
      await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(1, { value: PRICE });

      await expect(
        ticket.connect(buyer).transferFrom(buyer.address, buyer2.address, 1)
      ).to.be.revertedWithCustomError(ticket, "TransferNotAllowed");

      await ticket.connect(buyer).approve(buyer2.address, 1);
      await expect(
        ticket.connect(buyer2).transferFrom(buyer.address, buyer2.address, 1)
      ).to.be.revertedWithCustomError(ticket, "TransferNotAllowed");
    });

    it("returns face value as cap while resellable", async function () {
      await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(1, { value: PRICE });

      expect(await ticket.maxResalePrice(1)).to.equal(PRICE);
      expect(await ticket.isTicketResellable(1)).to.equal(true);
      expect(await ticket.resaleCap(12345n)).to.equal(12345n);
      expect(await ticket.maxResalePrice(99)).to.equal(0n);
    });

    it("blocks marketplace setup twice and by non-owner", async function () {
      await expect(
        ticket.setMarketplace(buyer.address)
      ).to.be.revertedWithCustomError(ticket, "MarketplaceAlreadySet");

      await expect(
        ticket.connect(buyer).setMarketplace(buyer.address)
      ).to.be.revertedWithCustomError(ticket, "OwnableUnauthorizedAccount");
    });

    it("rejects direct ETH payments", async function () {
      await expect(
        owner.sendTransaction({ to: await ticket.getAddress(), value: 1n })
      ).to.be.revertedWithCustomError(ticket, "DirectPaymentNotAllowed");
    });
  });

  describe("cancellation and refunds", function () {
    it("cancels before start and refunds exactly once", async function () {
      const { eventId } = await createEvent(ticket, verifier, { maxSupply: 2 });
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });

      await expect(ticket.cancelEvent(eventId))
        .to.emit(ticket, "EventCancelled")
        .withArgs(eventId);
      expect((await ticket.getEventInfo(eventId)).cancelled).to.equal(true);

      const refundTx = await ticket.connect(buyer).claimRefund(1);
      await expect(refundTx)
        .to.emit(ticket, "RefundClaimed")
        .withArgs(eventId, 1n, buyer.address, PRICE);
      await expect(refundTx).to.changeEtherBalance(buyer, PRICE);

      expect(await ticket.eventBalance(eventId)).to.equal(0n);
      expect((await ticket.getTicket(1)).refunded).to.equal(true);
      await expect(ticket.ownerOf(1)).to.be.revertedWithCustomError(ticket, "ERC721NonexistentToken");

      await expect(
        ticket.connect(buyer).claimRefund(1)
      ).to.be.revertedWithCustomError(ticket, "AlreadyRefunded");
    });

    it("enforces organizer, timing and ownership on cancel and refund", async function () {
      const { eventId, start } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });

      await expect(
        ticket.connect(buyer).cancelEvent(eventId)
      ).to.be.revertedWithCustomError(ticket, "OwnableUnauthorizedAccount");

      await expect(
        ticket.connect(buyer).claimRefund(1)
      ).to.be.revertedWithCustomError(ticket, "EventNotActive");

      await time.increaseTo(start);
      await expect(
        ticket.cancelEvent(eventId)
      ).to.be.revertedWithCustomError(ticket, "EventNotActive");
    });

    it("rejects refund by non-owner and for unknown ticket", async function () {
      const { eventId } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      await ticket.cancelEvent(eventId);

      await expect(
        ticket.connect(buyer2).claimRefund(1)
      ).to.be.revertedWithCustomError(ticket, "NotTicketOwner");

      await expect(
        ticket.connect(buyer).claimRefund(99)
      ).to.be.revertedWithCustomError(ticket, "TicketNotFound");
    });

    it("blocks a second cancellation", async function () {
      const { eventId } = await createEvent(ticket, verifier);
      await ticket.cancelEvent(eventId);
      await expect(
        ticket.cancelEvent(eventId)
      ).to.be.revertedWithCustomError(ticket, "EventIsCancelled");
    });
  });

  describe("organizer proceeds", function () {
    it("withdraws primary proceeds after the event ends", async function () {
      const { eventId, end } = await createEvent(ticket, verifier, { maxSupply: 2 });
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      await ticket.connect(buyer2).buyTicket(eventId, { value: PRICE });

      await expect(
        ticket.withdrawEventProceeds(eventId)
      ).to.be.revertedWithCustomError(ticket, "EventNotEnded");

      await time.increaseTo(BigInt(end) + 1n);
      await expect(ticket.withdrawEventProceeds(eventId)).to.changeEtherBalance(
        owner,
        PRICE * 2n
      );

      expect((await ticket.getEventInfo(eventId)).proceedsWithdrawn).to.equal(true);
      expect(await ticket.eventBalance(eventId)).to.equal(0n);
      await expect(
        ticket.withdrawEventProceeds(eventId)
      ).to.be.revertedWithCustomError(ticket, "NothingToWithdraw");
    });

    it("blocks proceeds after cancellation and for non-owner", async function () {
      const { eventId, end } = await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
      await ticket.cancelEvent(eventId);
      await time.increaseTo(BigInt(end) + 1n);

      await expect(
        ticket.withdrawEventProceeds(eventId)
      ).to.be.revertedWithCustomError(ticket, "EventIsCancelled");

      const { eventId: secondId, end: secondEnd } = await createEvent(ticket, verifier);
      await time.increaseTo(BigInt(secondEnd) + 1n);
      await expect(
        ticket.connect(buyer).withdrawEventProceeds(secondId)
      ).to.be.revertedWithCustomError(ticket, "OwnableUnauthorizedAccount");
    });
  });

  describe("views and guards", function () {
    it("reverts for unknown events and tickets", async function () {
      await expect(ticket.getEventInfo(1)).to.be.revertedWithCustomError(ticket, "EventNotFound");
      await expect(ticket.getTicket(1)).to.be.revertedWithCustomError(ticket, "TicketNotFound");
      await expect(ticket.tokenURI(1)).to.be.revertedWithCustomError(ticket, "ERC721NonexistentToken");
      await expect(ticket.checkinDigest(1, 1, 1)).to.be.revertedWithCustomError(ticket, "TicketNotFound");
    });

    it("reverts for marketplace-only transfer calls", async function () {
      await createEvent(ticket, verifier);
      await ticket.connect(buyer).buyTicket(1, { value: PRICE });
      await expect(
        ticket.connect(buyer).transferByMarketplace(buyer.address, buyer2.address, 1)
      ).to.be.revertedWithCustomError(ticket, "TransferNotAllowed");
    });
  });
});