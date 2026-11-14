const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { PRICE, deployFixture, createEvent, signCheckin } = require("./helpers");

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
    const abi = ethers.AbiCoder.defaultAbiCoder();
    const otherDigest = ethers.keccak256(
      abi.encode(
        ["uint256", "address", "uint256", "address", "uint256", "uint256"],
        [999n, await ticket.getAddress(), 1n, buyer.address, 1n, deadline]
      )
    );
    const signature = await buyer.signMessage(ethers.getBytes(otherDigest));

    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, signature)
    ).to.be.revertedWithCustomError(ticket, "InvalidSignature");

    const otherContractDigest = ethers.keccak256(
      abi.encode(
        ["uint256", "address", "uint256", "address", "uint256", "uint256"],
        [31337n, buyer2.address, 1n, buyer.address, 1n, deadline]
      )
    );
    const otherSignature = await buyer.signMessage(ethers.getBytes(otherContractDigest));

    await expect(
      ticket.connect(verifier).checkIn(1, 1, deadline, otherSignature)
    ).to.be.revertedWithCustomError(ticket, "InvalidSignature");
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
});