# NFT Ticketing

Course project for NFT event tickets. Each ticket is an ERC-721 token. The holder signs a message to check in, resale is only possible through the marketplace and capped at face value, and cancelled events pay refunds with a pull pattern.

Contracts live in `contracts/`, tests in `test/`, and local deployment scripts in `scripts/`. The web frontend is not built yet.

## Setup

You need Node 26 or newer and Foundry for Anvil.

```bash
npm install
npx hardhat compile
```

## Tests

```bash
npx hardhat test
npm run test:anvil
```

The second command starts Anvil, runs the suite against it and stops it. To run only the gas test:

```bash
npm run bench:anvil
```

## Local deployment

Start Anvil in one terminal:

```bash
anvil
```

In another:

```bash
npx hardhat run scripts/deploy.js --network anvil
```

This deploys the ticket contract, marketplace, a mock ETH/USD feed and the oracle. Addresses and ABIs are written to `web/deployments.json`. Redeploy after restarting Anvil.

For Sepolia, set `SEPOLIA_RPC_URL`, `SEPOLIA_PRIVATE_KEY` and optionally `CHAINLINK_ETH_USD_FEED`, `FEE_RECIPIENT` and `FEE_BPS`. Do not use the mock feed on a public network.

## Check-in

The holder signs the digest returned by `checkinDigest`. The event verifier submits it with `checkIn`.

```bash
RPC_URL=http://127.0.0.1:8545 \
TICKET_ADDRESS=0x... \
HOLDER_PRIVATE_KEY=0x... \
node scripts/sign-checkin.js 1 12345
```

The script prints the ticket id, nonce, deadline, holder and signature.

## Contracts

- `EventTicket.sol`: events, ticket sales, refunds, check-in and transfers.
- `TicketMarketplace.sol`: capped resale and fee handling.
- `EventPriceOracle.sol`: reads a Chainlink ETH/USD feed. Only used for display.
- `TicketLib.sol`: pure helpers for caps, fees and signatures.

A few rules are enforced on-chain: primary sale funds stay in the ticket contract until the event ends, tickets cannot be transferred outside the marketplace, and a used check-in signature cannot be replayed.
