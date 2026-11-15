# Ghid de demo (prezentare)

Ordinea urmeaza cerintele din `CERINTE_PROIECTE.pdf`. Cifrele de gas sunt cele observate pe Anvil local; pentru tabelul exact ruleaza `npm run bench:anvil`.

## 0. Pregatire (o singura data, ~2 minute)

```bash
npm install
npm test                      # 44 de teste
anvil                         # terminal 1
npm run deploy:anvil          # terminal 2
npm run seed                  # date demo: 3 evenimente, bilet listat/revandut, refund, check-in
npm run web                   # http://127.0.0.1:8080
```

In browser: MetaMask conectat la `http://127.0.0.1:8545`, chain id 31337, cu conturile Anvil importate (cheile sunt publice, doar pentru dev).
Conturi folosite: 0 = organizator/owner/fee recipient, 1 = cumparator, 2 = al doilea cumparator, 3 = verifier.

## 1. Partea 1 - contracte (obligatoriu)

| Cerinta | Ce arati | Unde |
|---|---|---|
| Tipuri Solidity (mapping, address, struct) | `Event`, `Ticket`, `Listing`; `eventBalance`, `usedDigests`, `pendingProceeds` | `EventTicket.sol`, `TicketMarketplace.sol` |
| Evenimente | `EventCreated`, `TicketPurchased`, `TicketResold`, ... | sectiunea `event` din ambele contracte; tab-ul Activity din UI |
| Modificatori | `onlyOwner`, `nonReentrant`, `onlyMarketplace` | `EventTicket.sol` |
| Tipuri de functii | `external`/`public`/`internal`/`private`, `view`, `pure`, `payable` | `resaleCap` (pure), `getEventInfo` (view), `buyTicket` (payable) |
| Transfer de ETH | cumparare, refund, retragere incasari, comision | `buyTicket`, `claimRefund`, `withdrawEventProceeds`, `withdrawProceeds`, `withdrawFees` |
| Interactiune intre contracte | marketplace apeleaza `IEventTicket` | `TicketMarketplace.list/buy` |
| Deploy local | `npm run deploy:anvil` | `scripts/deploy.js` |
| Deploy testnet | `npm run deploy:sepolia` (README, sectiunea Sepolia) | ruleaza doar cu RPC + cheie proprii; nu a fost rulat pe Sepolia real |

## 2. Partea 1 - optional

- Librarie: `TicketLib` (plafon revanzare, comision, digest check-in).
- Teste: `npm test`, `npm run test:anvil`.
- Patternuri OOP: interfata `IEventTicket`, mostenire (ERC721, Ownable, ReentrancyGuard), withdrawal pattern (pull payments).
- ERC: ERC-721.
- Oracol: `EventPriceOracle` (Chainlink ETH/USD, doar pentru afisare; local foloseste `MockV3Aggregator`).
- IPFS: `metadataURI` salvat per eveniment; in UI apare link catre gateway. Incarcarea efectiva pe IPFS nu este automatizata.

## 3. Partea 2 - aplicatia web

Scenariu in browser, in ordine:

1. **Provider, adresa, balanta**: `Connect wallet` (cont 1). Se vad adresa, balanta, chain 31337 si pretul ETH/USD.
2. **Retea gresita**: schimba reteaua in MetaMask -> apare avertisment si `Switch network`.
3. **Tranzactie + gas**: cont 0, `Create event`; observa mesajul "Gas estimate ... (limit ...)" apoi chitanta cu gas folosit si costul (aprox. 150k gas pentru `createEvent`).
4. **Cumparare** (cont 1): `Buy for 0.01 ETH` (~118k gas).
5. **Plafon revanzare**: in `My tickets`, listeaza la 0.02 ETH -> respins cu "Above the cap"; listeaza la 0.01 ETH (~84k gas).
6. **Update / Cancel listing** (~43k / ~30k gas), apoi listeaza din nou.
7. **Revanzare** (cont 2): `Buy` in Marketplace (~84k gas). Contul 1 apasa `Withdraw proceeds` (~33k gas), contul 0 apasa `Withdraw fees` (~37k gas).
8. **Refund**: pe un eveniment anulat, `Claim refund` (~53k gas).
9. **Check-in**: cont 1 `Sign check-in`; cont 3 (verifier) lipeste semnatura in `Submit check-in`. A doua incercare esueaza cu `AlreadyCheckedIn`, un cont care nu e verifier cu `NotVerifier` (erori custom decodate in UI).
10. **Evenimente live**: tab-ul Activity se actualizeaza dupa fiecare tranzactie.

## 4. Ce a fost verificat si ce nu

- Verificat manual in browser cu un wallet simulat pe Anvil: conectare, schimbare cont/retea, deconectare, creare eveniment, cumparare, listare, plafon, update/cancel listing, revanzare, retragere incasari si comisioane, refund, check-in, erori custom.
- Teste automate: 44 trec (`npm test`).
- Neverificat: rularea pe Sepolia real, MetaMask real (nu wallet simulat), incarcare IPFS.
