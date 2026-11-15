const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");

async function main() {
  const [deployer] = await ethers.getSigners();
  const feeRecipient = process.env.FEE_RECIPIENT || deployer.address;
  const feeBps = Number(process.env.FEE_BPS || 500);

  const Ticket = await ethers.getContractFactory("EventTicket");
  const ticket = await Ticket.deploy(deployer.address);
  await ticket.waitForDeployment();

  const Market = await ethers.getContractFactory("TicketMarketplace");
  const market = await Market.deploy(
    await ticket.getAddress(),
    deployer.address,
    feeRecipient,
    feeBps
  );
  await market.waitForDeployment();
  await (await ticket.setMarketplace(await market.getAddress())).wait();

  const network = await ethers.provider.getNetwork();
  const isLocal = Number(network.chainId) === 31337;
  let feedAddress = process.env.CHAINLINK_ETH_USD_FEED;
  if (!feedAddress && !isLocal) {
    // Sepolia ETH/USD feed from the Chainlink docs; never fall back to the mock on a public chain
    if (Number(network.chainId) === 11155111) {
      feedAddress = "0x694AA1769357215DE4FAC081bf1f309aDC325306";
    } else {
      throw new Error("Set CHAINLINK_ETH_USD_FEED: the mock feed is only for local chains");
    }
  }
  if (!feedAddress) {
    const Feed = await ethers.getContractFactory("MockV3Aggregator");
    const feed = await Feed.deploy(8, BigInt(process.env.ETH_USD_ANSWER || 2000n * 10n ** 8n));
    await feed.waitForDeployment();
    feedAddress = await feed.getAddress();
  }

  const Oracle = await ethers.getContractFactory("EventPriceOracle");
  const oracle = await Oracle.deploy(feedAddress);
  await oracle.waitForDeployment();

  const chainId = network.chainId;
  // pick the URL by chain, so a SEPOLIA_RPC_URL in .env never ends up in a local deployment
  const rpcUrl =
    Number(chainId) === 31337
      ? process.env.ANVIL_RPC_URL || process.env.RPC_URL || "http://127.0.0.1:8545"
      : process.env.SEPOLIA_RPC_URL || process.env.RPC_URL || "";
  const output = {
    chainId: Number(chainId),
    rpcUrl,
    deployer: deployer.address,
    feeRecipient,
    feeBps,
    eventTicket: await ticket.getAddress(),
    marketplace: await market.getAddress(),
    priceOracle: await oracle.getAddress(),
    priceFeed: feedAddress,
    abi: {
      eventTicket: require("../artifacts/contracts/EventTicket.sol/EventTicket.json").abi,
      marketplace: require("../artifacts/contracts/TicketMarketplace.sol/TicketMarketplace.json").abi,
      priceOracle: require("../artifacts/contracts/EventPriceOracle.sol/EventPriceOracle.json").abi,
    },
  };

  const webDir = path.join(__dirname, "..", "web");
  fs.mkdirSync(webDir, { recursive: true });
  const file = path.join(webDir, "deployments.json");
  fs.writeFileSync(file, JSON.stringify(output, null, 2));

  console.log("EventTicket:      ", output.eventTicket);
  console.log("TicketMarketplace:", output.marketplace);
  console.log("EventPriceOracle: ", output.priceOracle);
  console.log("Price feed:       ", output.priceFeed);
  console.log("Wrote", file);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});