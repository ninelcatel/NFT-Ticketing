require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
require("@nomicfoundation/hardhat-network-helpers");

// optional .env support without an extra dependency (Node 20.12+)
try {
  process.loadEnvFile();
} catch {
  // no .env file, rely on the shell environment
}

const { SEPOLIA_RPC_URL, SEPOLIA_PRIVATE_KEY } = process.env;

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
  mocha: {
    timeout: 60000,
  },
};