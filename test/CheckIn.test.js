const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { PRICE, deployFixture, createEvent, signCheckin, checkinDomain, checkinMessage, CHECKIN_TYPES } = require("./helpers");

describe("Check-in signatures", function () {
  let ticket, owner, buyer, buyer2, verifier;
  let eventId, start, end;

  beforeEach(async function () {
    ({ ticket, owner, buyer, buyer2, verifier } = await deployFixture());
    ({ eventId, start, end } = await createEvent(ticket, verifier, { maxSupply: 5 }));
    await ticket.connect(buyer).buyTicket(eventId, { value: PRICE });
    await ticket.connect(buyer2).buyTicket(eventId, { value: PRICE });
  });

  it("accepts a valid holder signature during the event", async function () {
    await time.increaseTo(start);
    const deadline = start + 3000;
    const signature = await signCheckin(ticket, buyer, 1, 42, deadline);

    await expect(ticket.connect(verifier).checkIn(1, 42, deadline, signature))
      .to.emit(ticket, "TicketCheckedIn")
      .withArgs(eventId, 1n, buyer.address, verifier.address);

    expect(await ticket.isCheckedIn(1)).to.equal(true);
    expect(await ticket.isTicketResellable(1)).to.equal(false);
    expect(await ticket.maxResalePrice(1)).to.equal(0n);
  });

  it("rejects replay and double check-in", async function () {
    await time.increaseTo(start);
    const deadline = start + 3000;
    const signature = await signCheckin(ticket, buyer, 1, 7, deadline);
    await ticket.connect(verifier).checkIn(1, 7, deadline, signature);

    await expect(
      ticket.connect(verifier).checkIn(1, 7, deadline, signature)
    ).to.be.revertedWithCustomError(ticket, "AlreadyCheckedIn");
  });

  it("rejects a signature from a different account", async function () {
    await time.increaseTo(start);
    const deadline = start + 3000;
    const signature = await signCheckin(ticket, buyer2, 1, 1, deadline);

    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, signature)
    ).to.be.revertedWithCustomError(ticket, "InvalidSignature");
  });

  it("rejects a signature for another ticket", async function () {
    await time.increaseTo(start);
    const deadline = start + 3000;
    const signature = await signCheckin(ticket, buyer, 2, 1, deadline);

    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, signature)
    ).to.be.revertedWithCustomError(ticket, "InvalidSignature");
  });

  it("rejects a signature bound to another chain id or contract", async function () {
    await time.increaseTo(start);
    const deadline = start + 3000;

    const otherChain = await signCheckin(ticket, buyer, 1, 1, deadline, { chainId: 999n });
    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, otherChain)
    ).to.be.revertedWithCustomError(ticket, "InvalidSignature");

    const otherContract = await signCheckin(ticket, buyer, 1, 1, deadline, { verifyingContract: buyer2.address });
    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, otherContract)
    ).to.be.revertedWithCustomError(ticket, "InvalidSignature");
  });

  it("rejects a legacy personal_sign signature over the raw digest", async function () {
    await time.increaseTo(start);
    const deadline = start + 3000;
    const digest = await ticket.checkinDigest(1, 1, deadline);
    const legacy = await buyer.signMessage(ethers.getBytes(digest));
    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, legacy)
    ).to.be.revertedWithCustomError(ticket, "InvalidSignature");
  });

  it("exposes an EIP-712 domain and a digest equal to the typed data hash", async function () {
    const deadline = start + 3000;
    const [, name, version, chainId, verifyingContract] = await ticket.eip712Domain();
    expect(name).to.equal("EventTicket");
    expect(version).to.equal("1");
    expect(chainId).to.equal((await ethers.provider.getNetwork()).chainId);
    expect(verifyingContract).to.equal(await ticket.getAddress());

    const domain = await checkinDomain(ticket);
    const message = await checkinMessage(ticket, buyer.address, 1, 1, deadline);
    expect(await ticket.checkinDigest(1, 1, deadline)).to.equal(
      ethers.TypedDataEncoder.hash(domain, CHECKIN_TYPES, message)
    );
  });

  it("rejects expired deadlines", async function () {
    await time.increaseTo(start);
    const deadline = start - 1;
    const signature = await signCheckin(ticket, buyer, 1, 1, deadline);

    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, signature)
    ).to.be.revertedWithCustomError(ticket, "DeadlineExpired");
  });

  it("rejects non-verifier callers", async function () {
    await time.increaseTo(start);
    const deadline = start + 3000;
    const signature = await signCheckin(ticket, buyer, 1, 1, deadline);

    await expect(
      ticket.connect(buyer).checkIn(1, 1, deadline, signature)
    ).to.be.revertedWithCustomError(ticket, "NotVerifier");
  });

  it("rejects check-in outside the event window", async function () {
    const deadline = start + 3000;
    const signature = await signCheckin(ticket, buyer, 1, 1, deadline);

    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, signature)
    ).to.be.revertedWithCustomError(ticket, "EventNotActive");

    await time.increaseTo(BigInt(end) + 1n);
    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, signature)
    ).to.be.revertedWithCustomError(ticket, "EventNotActive");
  });

  it("rejects check-in for a cancelled event and unknown ticket", async function () {
    await ticket.cancelEvent(eventId);
    await time.increaseTo(start);
    const deadline = start + 3000;
    const signature = await signCheckin(ticket, buyer, 1, 1, deadline);

    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, signature)
    ).to.be.revertedWithCustomError(ticket, "EventNotActive");

    await expect(
      ticket.connect(verifier).checkIn(99, 1, deadline, signature)
    ).to.be.revertedWithCustomError(ticket, "TicketNotFound");
  });

  describe("smart-contract wallets (ERC-1271)", function () {
    let wallet;

    beforeEach(async function () {
      const Wallet = await ethers.getContractFactory("MockERC1271Wallet");
      wallet = await Wallet.deploy(buyer.address);
      await wallet.waitForDeployment();
      await wallet.buy(await ticket.getAddress(), eventId, { value: PRICE });
    });

    it("accepts a signature from the wallet's authorised signer", async function () {
      await time.increaseTo(start);
      const deadline = start + 3000;
      const ticketId = 3;
      expect(await ticket.ownerOf(ticketId)).to.equal(await wallet.getAddress());

      const domain = await checkinDomain(ticket);
      const message = await checkinMessage(ticket, await wallet.getAddress(), ticketId, 1, deadline);
      const signature = await buyer.signTypedData(domain, CHECKIN_TYPES, message);

      await expect(ticket.connect(verifier).checkIn(ticketId, 1, deadline, signature))
        .to.emit(ticket, "TicketCheckedIn")
        .withArgs(eventId, ticketId, await wallet.getAddress(), verifier.address);
    });

    it("rejects a signature from someone the wallet does not recognise", async function () {
      await time.increaseTo(start);
      const deadline = start + 3000;
      const domain = await checkinDomain(ticket);
      const message = await checkinMessage(ticket, await wallet.getAddress(), 3, 1, deadline);
      const signature = await buyer2.signTypedData(domain, CHECKIN_TYPES, message);

      await expect(
        ticket.connect(verifier).checkIn(3, 1, deadline, signature)
      ).to.be.revertedWithCustomError(ticket, "InvalidSignature");
    });
  });
});
