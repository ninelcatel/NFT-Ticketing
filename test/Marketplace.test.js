const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const {
  PRICE,
  FEE_BPS,
  deployFixture,
  createEvent,
} = require("./helpers");

describe("TicketMarketplace", function () {
  let ticket, market, owner, buyer, buyer2, verifier, feeRecipient;
  let eventId, start, end;
  const FEE = (PRICE * BigInt(FEE_BPS)) / 10_000n;
  const SELLER_AMOUNT = PRICE - FEE;

  beforeEach(async function () {
    ({ ticket, market, owner, buyer, buyer2, verifier, feeRecipient } = await deployFixture());
    ({ eventId, start, end } = await createEvent(ticket, verifier, { maxSupply: 5 }));
    await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
  });

  describe("listing", function () {
    it("lists at a valid price and emits", async function () {
      await expect(market.connect(buyer).list(1, PRICE))
        .to.emit(market, "TicketListed")
        .withArgs(1n, buyer.address, PRICE);

      const listing = await market.getListing(1);
      expect(listing.seller).to.equal(buyer.address);
      expect(listing.price).to.equal(PRICE);
      expect(listing.active).to.equal(true);
    });

    it("rejects above-cap, zero, non-owner and duplicate listings", async function () {
      await expect(
        market.connect(buyer).list(1, PRICE + 1n)
      ).to.be.revertedWithCustomError(market, "PriceAboveCap");

      await expect(
        market.connect(buyer).list(1, 0)
      ).to.be.revertedWithCustomError(market, "InvalidPrice");

      await expect(
        market.connect(buyer2).list(1, PRICE)
      ).to.be.revertedWithCustomError(market, "NotTicketOwner");

      await market.connect(buyer).list(1, PRICE);
      await expect(
        market.connect(buyer).list(1, PRICE)
      ).to.be.revertedWithCustomError(market, "ListingExists");
    });

    it("updates and cancels a listing", async function () {
      await market.connect(buyer).list(1, PRICE);
      await expect(market.connect(buyer).updateListing(1, PRICE / 2n))
        .to.emit(market, "ListingUpdated")
        .withArgs(1n, buyer.address, PRICE / 2n);
      expect((await market.getListing(1)).price).to.equal(PRICE / 2n);

      await expect(market.connect(buyer).cancelListing(1))
        .to.emit(market, "ListingCancelled")
        .withArgs(1n, buyer.address);
      expect((await market.getListing(1)).active).to.equal(false);

      await expect(
        market.connect(buyer).buy(1, { value: PRICE / 2n })
      ).to.be.revertedWithCustomError(market, "ListingNotActive");
    });

    it("rejects updates by non-seller and on inactive listings", async function () {
      await expect(
        market.connect(buyer).updateListing(1, PRICE)
      ).to.be.revertedWithCustomError(market, "ListingNotActive");

      await market.connect(buyer).list(1, PRICE);
      await expect(
        market.connect(buyer2).updateListing(1, PRICE)
      ).to.be.revertedWithCustomError(market, "NotTicketOwner");

      await expect(
        market.connect(buyer2).cancelListing(1)
      ).to.be.revertedWithCustomError(market, "NotTicketOwner");
    });
  });

  describe("resale", function () {
    beforeEach(async function () {
      await market.connect(buyer).list(1, PRICE);
    });

    it("transfers the ticket, splits the fee and credits the seller", async function () {
      await expect(market.connect(buyer2).buy(1, { value: PRICE }))
        .to.emit(market, "TicketResold")
        .withArgs(1n, buyer.address, buyer2.address, PRICE, FEE);

      expect(await ticket.ownerOf(1)).to.equal(buyer2.address);
      expect(await market.pendingProceeds(buyer.address)).to.equal(SELLER_AMOUNT);
      expect(await market.pendingFees()).to.equal(FEE);
      expect((await market.getListing(1)).active).to.equal(false);
      expect(await ethers.provider.getBalance(await market.getAddress())).to.equal(PRICE);
    });

    it("rejects wrong payment and inactive listings", async function () {
      await expect(
        market.connect(buyer2).buy(1, { value: PRICE - 1n })
      ).to.be.revertedWithCustomError(market, "WrongPrice");

      await market.connect(buyer2).buy(1, { value: PRICE });
      await expect(
        market.connect(buyer2).buy(1, { value: PRICE })
      ).to.be.revertedWithCustomError(market, "ListingNotActive");
    });

    it("rejects a stale listing after event cancellation", async function () {
      await ticket.cancelEvent(eventId);
      await expect(
        market.connect(buyer2).buy(1, { value: PRICE })
      ).to.be.revertedWithCustomError(market, "TicketNotResellable");
    });

    it("pays seller proceeds once", async function () {
      await market.connect(buyer2).buy(1, { value: PRICE });

      await expect(market.connect(buyer).withdrawProceeds()).to.changeEtherBalance(
        buyer,
        SELLER_AMOUNT
      );
      expect(await market.pendingProceeds(buyer.address)).to.equal(0n);

      await expect(
        market.connect(buyer).withdrawProceeds()
      ).to.be.revertedWithCustomError(market, "NothingToWithdraw");
    });

    it("pays accrued fees to the recipient once", async function () {
      await market.connect(buyer2).buy(1, { value: PRICE });

      await expect(market.connect(owner).withdrawFees()).to.changeEtherBalance(
        feeRecipient,
        FEE
      );
      expect(await market.pendingFees()).to.equal(0n);

      await expect(
        market.connect(owner).withdrawFees()
      ).to.be.revertedWithCustomError(market, "NothingToWithdraw");
      await expect(
        market.connect(buyer).withdrawFees()
      ).to.be.revertedWithCustomError(market, "OwnableUnauthorizedAccount");
    });

    it("quotes the fee split", async function () {
      const [fee, sellerAmount] = await market.quote(PRICE);
      expect(fee).to.equal(FEE);
      expect(sellerAmount).to.equal(SELLER_AMOUNT);
    });

    it("rejects a second resale with a stale price above cap", async function () {
      await market.connect(buyer2).buy(1, { value: PRICE });
      await market.connect(buyer2).list(1, PRICE);

      const ev = await ticket.getEventInfo(eventId);
      await time.increaseTo(ev.startTime);
      await expect(
        market.connect(buyer).buy(1, { value: PRICE })
      ).to.be.revertedWithCustomError(market, "TicketNotResellable");
    });
  });

  describe("admin", function () {
    it("enforces fee bounds and ownership", async function () {
      await expect(market.connect(owner).setFee(1001)).to.be.revertedWithCustomError(
        market,
        "InvalidFee"
      );
      await expect(market.connect(buyer).setFee(100)).to.be.revertedWithCustomError(
        market,
        "OwnableUnauthorizedAccount"
      );
      await expect(market.connect(owner).setFee(100))
        .to.emit(market, "FeeUpdated")
        .withArgs(100);
      expect(await market.feeBps()).to.equal(100n);

      await expect(
        market.connect(owner).setFeeRecipient(ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(market, "ZeroAddress");
      await expect(market.connect(owner).setFeeRecipient(buyer.address))
        .to.emit(market, "FeeRecipientUpdated")
        .withArgs(buyer.address);
      expect(await market.feeRecipient()).to.equal(buyer.address);
    });

    it("rejects direct ETH payments", async function () {
      await expect(
        owner.sendTransaction({ to: await market.getAddress(), value: 1n })
      ).to.be.revertedWithCustomError(market, "DirectPaymentNotAllowed");
    });
  });

  describe("reentrancy", function () {
    it("blocks reentrancy through refund receive hooks", async function () {
      const attacker = await ethers.deployContract("ReentrancyAttacker", [await ticket.getAddress()]);
      await attacker.waitForDeployment();
      await attacker.buy(eventId, { value: PRICE });

      const ticketId = 2n;
      expect(await ticket.ownerOf(ticketId)).to.equal(await attacker.getAddress());
      await ticket.cancelEvent(eventId);

      await expect(attacker.attack(ticketId)).to.be.revertedWithCustomError(
        ticket,
        "TransferFailed"
      );
    });
  });
});