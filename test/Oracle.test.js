const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("EventPriceOracle", function () {
  it("reads the mock Chainlink feed", async function () {
    const Feed = await ethers.getContractFactory("MockV3Aggregator");
    const feed = await Feed.deploy(8, 2_000n * 10n ** 8n);
    await feed.waitForDeployment();

    const Oracle = await ethers.getContractFactory("EventPriceOracle");
    const oracle = await Oracle.deploy(await feed.getAddress());
    await oracle.waitForDeployment();

    const [answer, decimals, updatedAt] = await oracle.latestEthUsd();
    expect(answer).to.equal(2_000n * 10n ** 8n);
    expect(decimals).to.equal(8n);
    expect(updatedAt).to.be.greaterThan(0n);

    await feed.updateAnswer(2_500n * 10n ** 8n);
    expect((await oracle.latestEthUsd())[0]).to.equal(2_500n * 10n ** 8n);
  });

  it("rejects zero addresses and invalid prices", async function () {
    const Oracle = await ethers.getContractFactory("EventPriceOracle");
    await expect(Oracle.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(
      Oracle,
      "ZeroAddress"
    );

    const Feed = await ethers.getContractFactory("MockV3Aggregator");
    const feed = await Feed.deploy(8, 0);
    await feed.waitForDeployment();
    const oracle = await Oracle.deploy(await feed.getAddress());
    await oracle.waitForDeployment();

    await expect(oracle.latestEthUsd()).to.be.revertedWithCustomError(
      Oracle,
      "InvalidPrice"
    );
  });
});