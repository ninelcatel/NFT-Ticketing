// verifies the contracts listed in web/deployments.json on Etherscan
const { run } = require("hardhat");
const deployment = require("../web/deployments.json");

async function verify(address, constructorArguments) {
  try {
    await run("verify:verify", { address, constructorArguments });
  } catch (error) {
    if (!/already verified/i.test(error.message)) throw error;
    console.log(address, "already verified");
  }
}

async function main() {
  const { deployer, eventTicket, marketplace, priceOracle, priceFeed, feeRecipient, feeBps } = deployment;
  await verify(eventTicket, [deployer]);
  await verify(marketplace, [eventTicket, deployer, feeRecipient, feeBps]);
  await verify(priceOracle, [priceFeed]);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
