# NFT Ticketing

Course project for NFT event tickets. Each ticket is an ERC-721 token. The holder signs a message to check in, resale is only possible through the marketplace and capped at face value, and cancelled events pay refunds with a pull pattern.

Contracts live in `contracts/`, tests in `test/`, local deployment scripts in `scripts/`, and the web app in `web/`. The frontend is plain HTML, CSS and JavaScript with a vendored ethers v6 bundle, so there is no build step.

## Setup

You need Node 20 or newer (tested on Node 25.8; Hardhat 2 prints a support warning on very new Node versions, it still works) and Foundry for Anvil.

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

`test/Invariants.test.js` replays seeded random sequences of operations and checks the money invariants after each step. More seeds or steps: `FUZZ_SEEDS=1,2,3,4,5 FUZZ_STEPS=100 npx hardhat test test/Invariants.test.js`. CI (`.github/workflows/test.yml`) runs the suite on the Hardhat network and on Anvil.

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

### Sepolia

Copy `.env.example` to `.env` (gitignored, loaded automatically by `hardhat.config.js`), fill in `SEPOLIA_RPC_URL` and `SEPOLIA_PRIVATE_KEY` of a throwaway account with Sepolia test ETH, then:

```bash
npm run deploy:sepolia
```

On Sepolia the oracle uses the Chainlink ETH/USD feed (`0x694AA1769357215DE4FAC081bf1f309aDC325306`) unless `CHAINLINK_ETH_USD_FEED` is set. On any other non-local chain the script refuses to run without `CHAINLINK_ETH_USD_FEED`, so the mock feed can never end up on a public network. `FEE_RECIPIENT` and `FEE_BPS` are optional. The deployment is written to `web/deployments.json`, so the web app then points at Sepolia (connect a wallet on that network).

Current Sepolia deployment (chain id 11155111, fee 5 percent, Chainlink ETH/USD feed):

| Contract | Address |
|---|---|
| `EventTicket` | [`0xD11BF8E79E0f40e98b7e7407f517858A1153E4Ab`](https://sepolia.etherscan.io/address/0xD11BF8E79E0f40e98b7e7407f517858A1153E4Ab) |
| `TicketMarketplace` | [`0xC9bB8d3FAfb63a30790D8f36eEC03Fb779EeEeF2`](https://sepolia.etherscan.io/address/0xC9bB8d3FAfb63a30790D8f36eEC03Fb779EeEeF2) |
| `EventPriceOracle` | [`0x3acD7D9D37B9ec56Cf3d0e08faD674A86172D9F9`](https://sepolia.etherscan.io/address/0x3acD7D9D37B9ec56Cf3d0e08faD674A86172D9F9) |

The deployment was checked on-chain after the deploy: contract code present, owners, the marketplace link set on the ticket contract, the fee, and a live ETH/USD price from the oracle. `web/deployments.json` is gitignored, so after a fresh clone run `npm run deploy:sepolia` again (or `npm run deploy:anvil` for a local chain) to generate it.

The public Sepolia RPC endpoints rate limit browser clients. The app registers one event filter per contract to stay under the limits, but a dedicated endpoint (Alchemy, Infura) in `SEPOLIA_RPC_URL` is more reliable for a demo.

## Web app

The app reads `web/deployments.json` from its own origin. Serve the folder over HTTP:

```bash
npm run web
```

It listens on `http://127.0.0.1:8080` by default and copies the ethers UMD bundle from `node_modules` to `web/vendor/`. Override with `WEB_PORT` and `WEB_HOST`.

Connect an injected wallet such as MetaMask. For the local demo, add an Anvil network with RPC `http://127.0.0.1:8545` and chain id `31337`, then import one of the Anvil private keys printed at startup. The owner account is the deployer, so it can create and cancel events and receive fees.

Without a wallet the app runs in read-only mode over the configured RPC URL (`rpcUrl` in `deployments.json`).

To populate a fresh local chain with demo events, tickets, a resale and a cancelled event:

```bash
npm run seed
```

The seed uses the first four Anvil accounts: owner, two buyers and a verifier. It skips a chain that already has events; set `SEED_FORCE=1` to add another batch.

What the app covers:

- wallet address, ETH balance, chain check and ETH/USD oracle price
- event list with status, escrow balance, metadata link, buy and owner controls
- event creation with a verifier address
- owned tickets, capped resale listing, price updates and listing cancellation
- marketplace with fee quote, resale purchases, seller proceeds and fee withdrawal
- refund claims after cancellation
- holder check-in signing, payload copy and verifier submission
- live contract event feed
- gas estimate, a 20 percent gas limit margin and receipt gas cost
- pending, confirmed and failed transaction states with custom error decoding

## Check-in

The holder signs EIP-712 typed data (`CheckIn(eventId, ticketId, holder, nonce, deadline)`) under the domain `EventTicket` / `1` / chain id / contract address, so the wallet shows the ticket, event and deadline instead of an opaque hash. The event verifier submits the signature with `checkIn`. The contract checks it with OpenZeppelin `SignatureChecker`, so contract wallets that implement ERC-1271 (for example Safe) can hold and check in tickets too. Each digest is single-use.

```bash
RPC_URL=http://127.0.0.1:8545 \
TICKET_ADDRESS=0x... \
HOLDER_PRIVATE_KEY=0x... \
node scripts/sign-checkin.js 1 12345
```

The script prints the ticket id, nonce, deadline, holder and signature. `checkinDigest(ticketId, nonce, deadline)` returns the typed-data hash the contract verifies.

## Event metadata on IPFS

`metadata/example-event.json` shows the metadata format (ERC-721 style: name, description, image, attributes). To pin a file and get the URI for the "Metadata URI" field:

```bash
IPFS_API_URL=http://127.0.0.1:5001 npm run upload:metadata -- metadata/my-event.json   # local IPFS (kubo) node
PINATA_JWT=... npm run upload:metadata -- metadata/my-event.json                        # Pinata
```

It prints `ipfs://<cid>` and a gateway link. The script was tested against local mock servers that imitate both APIs; it has not been run against a real IPFS node or Pinata account.

## Contracts

- `EventTicket.sol`: events, ticket sales, refunds, check-in and transfers.
- `TicketMarketplace.sol`: capped resale and fee handling.
- `EventPriceOracle.sol`: reads a Chainlink ETH/USD feed. Only used for display.
- `TicketLib.sol`: pure helpers for caps, fees and the EIP-712 struct hash.
- `mocks/`: Chainlink feed mock, reentrancy attacker and an ERC-1271 wallet, used by tests only.

A few rules are enforced on-chain: primary sale funds stay in the ticket contract until the event ends, tickets cannot be transferred outside the marketplace, and a used check-in signature cannot be replayed.

Hardening that came out of the self-review in `AUDIT.md`: ownership uses `Ownable2Step` (the new owner must accept) and `renounceOwnership` is disabled on both contracts, so escrowed proceeds cannot be locked by a mistake; the marketplace fee is stored in the listing when it is created and can only go down afterwards; check-in uses EIP-712 and ERC-1271 instead of a raw `personal_sign` hash; the UI shows the age of the oracle price and flags it when stale.

## Requirement coverage

| Requirement | Where |
|---|---|
| Solidity mappings, address and struct types | `EventTicket` events, tickets, balances and digests; marketplace listings |
| Events | every state change emits an event; the web activity feed reads them |
| Modifiers | `onlyOwner`, `nonReentrant`, `onlyMarketplace` |
| Function types | external, public, internal and private functions plus view, pure and payable |
| ETH transfers | primary sales, refunds, organizer withdrawal, resale purchase, seller and fee withdrawals |
| Contract interaction | marketplace calls `IEventTicket`; ticket contracts call `TicketLib` |
| Local or testnet deployment | `scripts/deploy.js` on Anvil, and deployed on Sepolia (addresses in the Sepolia section) |
| Library | `TicketLib` for caps, fees and the check-in struct hash |
| Tests | Hardhat suites (unit, edge cases, gas, reentrancy, ERC-1271), also run against Anvil |
| OOP patterns | interface, inheritance, library and withdrawal patterns |
| ERC standard | ERC-721 through OpenZeppelin, ERC-165, EIP-712 typed signatures, ERC-1271 contract wallets |
| Oracle | `EventPriceOracle` reads a Chainlink feed, mock feed for local runs |
| Decentralized storage | event metadata URI, IPFS gateway link in the UI, `npm run upload:metadata` (kubo or Pinata) |
| Web3 provider, account and balance | wallet panel using `BrowserProvider`, chain check and ETH balance |
| Transaction calls | create, buy, list, resell, refund, withdraw and check-in actions |
| Event handling | live contract listeners plus a history query feed |
| Gas analysis | `estimateGas`, a 20 percent limit margin and receipt gas report |
| Transaction state control | pending, confirmed and failed states with custom error decoding |
