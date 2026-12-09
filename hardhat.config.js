require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
require("@nomicfoundation/hardhat-network-helpers");
require("@nomicfoundation/hardhat-verify");

// optional .env support without an extra dependency (Node 20.12+)
try {
  process.loadEnvFile();
} catch {
  // no .env file, rely on the shell environment
}

const { extendEnvironment } = require("hardhat/config");

// Anvil answers eth_sendTransaction before the new block is visible to reads, and
// hardhat-ethers returns as soon as the pending tx is found. Code that does not call
// tx.wait() (tests, scripts) can then read stale state. On the local dev networks wait
// for the receipt inside sendTransaction so behaviour matches the in-process network.
extendEnvironment((hre) => {
  if (hre.network.name !== "anvil" && hre.network.name !== "localhost") return;
  const { HardhatEthersSigner } = require("@nomicfoundation/hardhat-ethers/signers");
  if (HardhatEthersSigner.prototype.__waitsForReceipt) return;
  const send = HardhatEthersSigner.prototype.sendTransaction;
  HardhatEthersSigner.prototype.sendTransaction = async function (tx) {
    const response = await send.call(this, tx);
    for (let i = 0; i < 200; i++) {
      if (await this.provider.getTransactionReceipt(response.hash)) break; // a reverted receipt also ends the wait
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return response;
  };
  HardhatEthersSigner.prototype.__waitsForReceipt = true;
});

const { SEPOLIA_RPC_URL, SEPOLIA_PRIVATE_KEY, ETHERSCAN_API_KEY } = process.env;

module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
      viaIR: true,
    },
  },
  networks: {
    hardhat: {},
    localhost: {
      url: "http://127.0.0.1:8545",
    },
    anvil: {
      url: process.env.ANVIL_RPC_URL || "http://127.0.0.1:8545",
      accounts: "remote",
    },
    ...(SEPOLIA_RPC_URL
      ? {
          sepolia: {
            url: SEPOLIA_RPC_URL,
            accounts: SEPOLIA_PRIVATE_KEY ? [SEPOLIA_PRIVATE_KEY] : [],
          },
        }
      : {}),
  },
  etherscan: { apiKey: ETHERSCAN_API_KEY || "" },
  sourcify: { enabled: false },
  mocha: {
    timeout: 60000,
  },
};