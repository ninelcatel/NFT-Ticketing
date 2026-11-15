# Audit notes

Manual review (and the follow-up fixes, see the Status column) of `EventTicket`, `TicketMarketplace`, `TicketLib` and `EventPriceOracle`, plus the behaviours covered by `test/EdgeCases.test.js`. This is a self-review for a course project, not a professional audit; nothing was run through static analyzers or fuzzers.

**Result: no critical or high-severity issue found.** Funds cannot be taken by third parties in the paths reviewed. The points below are low-severity risks and design choices worth knowing about.

## Checked and fine

- **Reentrancy**: every function that sends ETH is `nonReentrant` and updates state first (refund burns the ticket before paying; marketplace credits `pendingProceeds` before the transfer). Marketplace payouts are pull-based. `ReentrancyAttacker` is exercised in the tests.
- **Solvency**: the marketplace balance always equals `pendingProceeds + pendingFees` (test "keeps its ETH balance equal..."). The ticket contract holds exactly the escrowed `eventBalance` values.
- **Time boundaries**: sales and resale close at `startTime`, check-in is allowed from `startTime` through `endTime` inclusive, proceeds open at `endTime + 1`. No overlap that lets proceeds be withdrawn while check-in is still possible.
- **Check-in replay**: the EIP-712 digest binds chain id, contract, event, ticket, current holder, nonce and deadline; each digest is single-use and a ticket can be checked in once. OpenZeppelin `ECDSA` rejects malleable signatures.
- **Resale cap**: re-checked at listing, update and purchase, so a stale listing cannot exceed face value or sell a ticket of a cancelled event.
- **Transfers**: direct transfers are blocked in `_update`; approvals can be set but are useless; `transferByMarketplace` fails if `from` is not the owner (OpenZeppelin check).

## Findings

| # | Severity | Finding | Suggested change | Status |
|---|---|---|---|---|
| 1 | Low | `Ownable.renounceOwnership` is not disabled. If the owner renounces, escrowed proceeds can never be withdrawn and `setMarketplace` can no longer be called. A mistyped `transferOwnership` has the same effect. | Override `renounceOwnership` to revert and use `Ownable2Step`. | **Fixed**: `Ownable2Step` on both contracts, `renounceOwnership` reverts with `RenounceDisabled`. |
| 2 | Low | The marketplace fee is read at purchase time. The owner can raise it (max 10%) after a seller listed, and the seller then receives less than expected. | Store the fee in the listing, or emit a notice and document it. Bounded by the 10% cap. | **Fixed**: the fee is stored in the listing; at purchase `min(listing fee, current fee)` applies, so it can only go down. |
| 3 | Info | A refund pays the face value to the *current* holder regardless of what they paid on resale. Not a solvency issue (escrow holds exactly one face value per ticket), but it shifts the risk of cancellation to resale buyers. | Document it in the UI near the Buy button. | **Mitigated**: note next to the Buy button in the UI; contract behaviour unchanged on purpose (escrow holds one face value per ticket). |
| 4 | Info | Check-in uses `ECDSA.recover` only, so smart-contract wallets (for example Safe) cannot check in. | Add ERC-1271 support through `SignatureChecker`, if contract wallets matter. | **Fixed**: `SignatureChecker` accepts ECDSA and ERC-1271 signatures (tested with a mock contract wallet). |
| 5 | Info | The holder signs a raw 32-byte hash with `personal_sign`, so the wallet shows an opaque hex string. | Use EIP-712 typed data so the wallet shows ticket, event and deadline. | **Fixed**: EIP-712 typed data with a domain bound to chain id and contract. |
| 6 | Info | `createEvent` is `onlyOwner`, so there is a single organizer; `Event.organizer` is stored but access control uses the contract owner. A new owner can withdraw proceeds of events created by the old one. | Fine for the course scope; document as the intended trust model. | **Documented**: intended trust model (single organizer who owns the contract). |
| 7 | Info | The seller can buy their own listing (a wash trade that only costs the fee). Tiny prices round the fee down to zero. | None needed. | **Accepted**: no change. |
| 8 | Info | `IEventTicket.isCheckedIn` and `eventCancelled` are not used by the marketplace. | Remove them or keep them for external integrations. | **Fixed**: removed from `IEventTicket`; the two functions stay as public views on `EventTicket`. |
| 9 | Info | `EventPriceOracle` does not check price staleness. It is display-only, so no contract logic depends on it. | Show the update time in the UI or add a staleness check. | **Mitigated**: the UI shows the age of the price and flags it as stale after 3 hours; no on-chain check since the oracle is display-only. |

## Not covered

No static analysis (Slither), fuzzing, formal verification or gas-griefing review beyond the loop-free design. Findings 1, 2, 4, 5 and 8 were fixed in the hardening branch and are covered by `test/EdgeCases.test.js` and `test/CheckIn.test.js`. Finding 3 is still demonstrated by a test marked "documents".
