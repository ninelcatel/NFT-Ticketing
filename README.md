# NFT Ticketing

Course project for NFT event tickets. Each ticket is an ERC-721 token. The holder signs a typed message to check in, resale is only possible through the marketplace and capped at face value, and cancelled events pay refunds with a pull pattern.

Contracts are in `contracts/`, tests in `test/`, scripts in `scripts/`, and the web app in `web/`. The app is plain HTML, CSS and JavaScript with ethers v6 loaded from `node_modules` (`npm run web` copies the bundle to `web/vendor/`), so there is no build step.

## Setup

You need Node 20 or newer and Foundry for Anvil. The tests were run on Node 26; Hardhat prints a support warning on very new versions but works.

```bash
npm install
npx hardhat compile
```

## Tests

```bash
npm test
npm run test:anvil
```

Both run the same 79 tests: unit tests, edge cases, gas checks, a reentrancy attacker, an ERC-1271 contract wallet and the metadata upload script. The Anvil command starts a node on a random port, runs the suite and stops it.

`test/Invariants.test.js` replays seeded random operation sequences and checks the money invariants after every step. More seeds or steps:

```bash
FUZZ_SEEDS=1,2,3,4,5 FUZZ_STEPS=100 npx hardhat test test/Invariants.test.js
```

CI in `.github/workflows/test.yml` runs the suite on the Hardhat network and on Anvil.

## Local run

Terminal 1:

```bash
anvil
```

Terminal 2:

```bash
npm run deploy:anvil
npm run seed
npm run web
```

The app is at `http://127.0.0.1:8080`. Connect MetaMask to `http://127.0.0.1:8545`, chain id 31337, and import one of the Anvil private keys printed at startup. The seed uses accounts 0 to 3: owner and fee recipient, two buyers, and a verifier. It creates three events, a resale, a refund case and a checked-in ticket. `SEED_FORCE=1 npm run seed` adds another batch.

The web app also runs read-only without a wallet by reading the RPC URL from `web/deployments.json`.

## Demo

1. Connect account 1. The page shows the address, ETH balance, chain id and ETH/USD price.
2. Switch MetaMask to another network. The app warns and offers `Switch network`.
3. As account 0, create an event. Watch the gas estimate, the 20 percent limit margin and the receipt cost.
4. Buy a ticket as account 1.
5. Try to list it above face value. The contract rejects it with `PriceAboveCap`. List it at face value instead.
6. Buy the resale as account 2, then withdraw seller proceeds as account 1 and fees as account 0.
7. On a cancelled event, claim a refund. The ticket is burned and the ETH is pulled by the holder.
8. Sign the check-in payload as the holder. Submit it from the verifier account. A second submission fails with `AlreadyCheckedIn`; a non-verifier fails with `NotVerifier`.
9. Watch the Activity tab update from contract events.
10. In the Ownership panel, propose account 1 as the new owner and accept from account 1. Ownership only changes after acceptance.

## Sepolia

Copy `.env.example` to `.env`, fill in `SEPOLIA_RPC_URL` and the private key of a throwaway funded account, then:

```bash
npm run deploy:sepolia
```

The oracle uses the Chainlink ETH/USD feed `0x694AA1769357215DE4FAC081bf1f309aDC325306` on Sepolia. On other non-local chains the deploy script refuses to run without `CHAINLINK_ETH_USD_FEED`, so the mock feed cannot end up on a public network.

Current deployment (chain id 11155111, fee 5 percent):

| Contract | Address |
|---|---|
| `EventTicket` | [`0xD11BF8E79E0f40e98b7e7407f517858A1153E4Ab`](https://sepolia.etherscan.io/address/0xD11BF8E79E0f40e98b7e7407f517858A1153E4Ab) |
| `TicketMarketplace` | [`0xC9bB8d3FAfb63a30790D8f36eEC03Fb779EeEeF2`](https://sepolia.etherscan.io/address/0xC9bB8d3FAfb63a30790D8f36eEC03Fb779EeEeF2) |
| `EventPriceOracle` | [`0x3acD7D9D37B9ec56Cf3d0e08faD674A86172D9F9`](https://sepolia.etherscan.io/address/0x3acD7D9D37B9ec56Cf3d0e08faD674A86172D9F9) |

The deployment was read back on-chain: code is present, owners and the marketplace link are set, the fee is correct and the oracle returns a live price. The source in this repo compiles to the same bytecode metadata as the deployed contracts. To publish it on Etherscan, set `ETHERSCAN_API_KEY` in `.env` and run `npm run verify:sepolia`, which reads `web/deployments.json`. The public Sepolia RPC endpoints rate limit browser clients; a dedicated endpoint is more reliable for a demo.

## Check-in

The holder signs EIP-712 typed data (`CheckIn(eventId, ticketId, holder, nonce, deadline)`) under the `EventTicket` / `1` domain, bound to the chain id and contract address. The wallet shows the ticket and deadline instead of an opaque hash. The event verifier submits the signature with `checkIn`; OpenZeppelin `SignatureChecker` accepts both EOA signatures and ERC-1271 contract wallets such as Safe. Each digest is single-use.

```bash
RPC_URL=http://127.0.0.1:8545 \
TICKET_ADDRESS=0x... \
HOLDER_PRIVATE_KEY=0x... \
node scripts/sign-checkin.js 1 12345
```

`checkinDigest(ticketId, nonce, deadline)` returns the typed-data hash the contract verifies.

## Metadata on IPFS

`metadata/example-event.json` is the template: name, description, image and attributes. The image contains a placeholder, so replace it before uploading.

```bash
IPFS_API_URL=http://127.0.0.1:5001 npm run upload:metadata -- metadata/my-event.json
PINATA_JWT=... npm run upload:metadata -- metadata/my-event.json
```

The script prints `ipfs://<cid>` and a gateway link. It was tested against a real local kubo node: a copy without the image placeholder returned `ipfs://bafkreibicsb6rpyylohdpgqjxqutwknfwhd677w5fqmajiofjoqlxzxx5m`. Pinata support is covered by mock-server tests.

## Gas

Measured on Anvil with `npm run bench:anvil`. Exact numbers move slightly with storage state.

| Operation | Gas |
|---|---:|
| `createEvent` | 188358 |
| `buyTicket` | 135110 |
| `list` | 86326 |
| resale `buy` | 130809 |
| `checkIn` | 69185 |
| `claimRefund` | 52533 |

## Contracts

- `EventTicket.sol`: events, ticket sales, refunds, check-in, transfers and organizer proceeds.
- `TicketMarketplace.sol`: capped resale, fee snapshot, seller and fee withdrawals.
- `EventPriceOracle.sol`: reads a Chainlink ETH/USD feed. Display only.
- `TicketLib.sol`: resale cap, fee and EIP-712 struct hash helpers.
- `mocks/`: Chainlink mock, reentrancy attacker and ERC-1271 wallet, used by tests only.

Rules enforced on-chain: primary funds stay escrowed until the event ends, tickets cannot be transferred outside the marketplace, the resale price cannot exceed face value, and a used check-in signature cannot be replayed.

## Security notes

A self-review plus Slither 0.11.6 found no high or medium issues. Slither reported 12 results, all reviewed: low-level calls (checked `call{value:}` in `nonReentrant` functions), timestamp use (event windows are long), one unused return value in the display-only oracle, and one false positive on `ownerOf`.

The review led to `Ownable2Step` with `renounceOwnership` disabled, a fee snapshot per listing that can only go down, EIP-712 typed check-in, ERC-1271 wallet support, and an oracle age warning in the UI. Randomised invariant tests cover solvency and fund draining.

Not covered: external audit, formal verification, coverage-guided fuzzing (Echidna or Foundry), and Etherscan source verification (the script is ready, see Sepolia).

## Requirement coverage

| Requirement | Where |
|---|---|
| Solidity mappings, address and struct types | `EventTicket` events, tickets, balances and digests; marketplace listings |
| Events | every state change emits an event; the web Activity feed reads them |
| Modifiers | `onlyOwner`, `nonReentrant`, `onlyMarketplace` |
| Function types | external, public, internal and private functions plus view, pure and payable |
| ETH transfers | primary sales, refunds, organizer withdrawal, resale purchase, seller and fee withdrawals |
| Contract interaction | marketplace calls `IEventTicket`; the ticket contract calls `TicketLib` |
| Local or testnet deployment | `scripts/deploy.js` on Anvil, plus the Sepolia deployment above |
| Library | `TicketLib` for caps, fees and the check-in struct hash |
| Tests | Hardhat suites for unit, edge cases, gas, reentrancy and ERC-1271, also run against Anvil |
| OOP patterns | interface, inheritance, library and withdrawal patterns |
| ERC standards | ERC-721 through OpenZeppelin, ERC-165, EIP-712 typed signatures, ERC-1271 contract wallets |
| Oracle | `EventPriceOracle` reads a Chainlink feed, mock feed for local runs |
| Decentralized storage | per-event metadata URI, IPFS gateway link in the UI, `npm run upload:metadata` (kubo or Pinata) |
| Web3 provider, account and balance | wallet panel using `BrowserProvider`, chain check and ETH balance |
| Transaction calls | create, buy, list, resell, refund, withdraw and check-in actions |
| Event handling | live contract listeners plus a history query feed |
| Gas analysis | `estimateGas`, a 20 percent limit margin and receipt gas report |
| Transaction state control | pending, confirmed and failed states with custom error decoding |
