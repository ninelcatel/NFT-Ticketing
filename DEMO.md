# Ghid de demo (prezentare)

Ordinea urmeaza cerintele din `CERINTE_PROIECTE.pdf`. Cifrele de gas sunt masurate pe Anvil local cu `npm run bench:anvil` (rotunjite); rezultatele exacte difera usor in functie de continutul stocarii.

## 0. Pregatire (o singura data, ~2 minute)

```bash
npm install
npm test                      # 79 de teste (unitare, cazuri limita, invarianti aleatorii, script IPFS)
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
| Deploy testnet | `npm run deploy:sepolia` (README, sectiunea Sepolia) | rulat pe Sepolia real; adresele contractelor sunt in README, cu link catre Etherscan |

## 2. Partea 1 - optional

- Librarie: `TicketLib` (plafon revanzare, comision, struct hash EIP-712 pentru check-in).
- Teste: `npm test`, `npm run test:anvil` (aceleasi 79 de teste pe Anvil), CI in GitHub Actions (`.github/workflows/test.yml`), teste cu secvente aleatorii si invarianti (`test/Invariants.test.js`), analiza statica Slither (rezultate in `AUDIT.md`).
- Patternuri OOP: interfata `IEventTicket`, mostenire (ERC721, Ownable2Step, EIP712, ReentrancyGuard), withdrawal pattern (pull payments).
- ERC / standarde: ERC-721, EIP-712 (semnatura tipizata la check-in), ERC-1271 (wallet-uri smart contract, ex. Safe).
- Oracol: `EventPriceOracle` (Chainlink ETH/USD, doar pentru afisare; local foloseste `MockV3Aggregator`).
- IPFS: `metadataURI` salvat per eveniment; in UI apare link catre gateway. Scriptul `npm run upload:metadata` incarca JSON-ul pe un nod IPFS (kubo) sau Pinata si afiseaza `ipfs://<cid>`; testat doar cu servere mock.

## 3. Partea 2 - aplicatia web

Scenariu in browser, in ordine:

1. **Provider, adresa, balanta**: `Connect wallet` (cont 1). Se vad adresa, balanta, chain 31337 si pretul ETH/USD.
2. **Retea gresita**: schimba reteaua in MetaMask -> apare avertisment si `Switch network`.
3. **Tranzactie + gas**: cont 0, `Create event`; observa mesajul "Gas estimate ... (limit ...)" apoi chitanta cu gas folosit si costul (aprox. 188k gas pentru `createEvent`).
4. **Cumparare** (cont 1): `Buy for 0.01 ETH` (~135k gas).
5. **Plafon revanzare**: in `My tickets`, listeaza la 0.02 ETH -> respins cu "Above the cap"; listeaza la 0.01 ETH (~86k gas).
6. **Update / Cancel listing** (~45k / ~30k gas), apoi listeaza din nou.
7. **Revanzare** (cont 2): `Buy` in Marketplace (~131k gas). Contul 1 apasa `Withdraw proceeds` (~33k gas), contul 0 apasa `Withdraw fees` (~39k gas).
8. **Refund**: pe un eveniment anulat, `Claim refund` (~53k gas).
9. **Check-in**: cont 1 `Sign check-in` (MetaMask arata campurile eveniment/bilet/deadline, nu un hash opac, deoarece e EIP-712); cont 3 (verifier) lipeste semnatura in `Submit check-in`. A doua incercare esueaza cu `AlreadyCheckedIn`, un cont care nu e verifier cu `NotVerifier` (erori custom decodate in UI).
10. **Evenimente live**: tab-ul Activity se actualizeaza dupa fiecare tranzactie.
11. **Transfer de ownership in doi pasi**: panoul `Ownership`; contul 0 propune contul 1 (`Propose`), apoi contul 1 apasa `Accept ownership`. Pana la acceptare, owner-ul ramane neschimbat.

## 4. Ce a fost verificat si ce nu

- Verificat manual in browser cu un wallet simulat pe Anvil: conectare, schimbare cont/retea, deconectare, creare eveniment, cumparare, listare, plafon, update/cancel listing, revanzare, retragere incasari si comisioane, refund, check-in, erori custom, propunere si acceptare de ownership.
- Teste automate: 79 trec atat cu `npm test`, cat si cu `npm run test:anvil`. Workflow-ul GitHub Actions (`hardhat` si `anvil`) ruleaza pe GitHub si trece pe `main` (tab-ul Actions).
- Slither: 12 rezultate, toate analizate (niciunul de severitate medie/mare), vezi `AUDIT.md`.
- Verificat pe Sepolia: contractele sunt deployate (cod, owner, legatura marketplace, comision, pret oracol Chainlink citite on-chain), iar aplicatia web citeste datele de pe Sepolia; tranzactiile cu MetaMask real pe Sepolia au fost incercate manual de autor.
- Scenariul complet de mai sus (toti cei 11 pasi) a fost rulat si pe Anvil cu un wallet simulat in browser, cu tranzactii reale pe lant: plafonul de revanzare, refund-ul, check-in-ul cu erori custom si transferul de ownership in doi pasi au dat rezultatele asteptate.
- Neverificat: incarcare IPFS reala (scriptul `upload:metadata` a fost testat doar cu servere mock; nu a fost folosit un nod kubo sau un cont Pinata).

## 5. Intrebari probabile

- **De ce nu se poate transfera biletul direct?** `_update` blocheaza orice transfer care nu vine de la marketplace; astfel plafonul la valoarea nominala nu poate fi ocolit prin transfer simplu (OTC).
- **Cine plateste comisionul si cat poate fi?** Vanzatorul, maximum 10%. Procentul este salvat in listing la momentul listarii si poate doar sa scada, deci owner-ul nu il poate mari dupa ce cineva a listat.
- **Ce se intampla daca evenimentul e anulat?** Fiecare detinator isi cere refund-ul (pull payment); biletul se arde si se plateste valoarea nominala detinatorului curent, indiferent cat a platit la revanzare. Incasarile nu mai pot fi retrase de organizator.
- **Cum se previne reentranta?** `nonReentrant` pe toate functiile care trimit ETH, stare actualizata inainte de transfer (CEI), plati pull; exista un contract atacator in teste.
- **De ce EIP-712 si nu `personal_sign`?** Wallet-ul afiseaza campurile semnate, iar domeniul leaga semnatura de lant si contract; hash-ul opac din varianta veche era o problema de UX si de securitate.
- **Ce rol are ERC-1271?** Permite ca detinatorul biletului sa fie un smart-contract wallet (Safe etc.); `SignatureChecker` verifica fie ECDSA, fie `isValidSignature`.
- **Ce face oracolul?** Citeste ETH/USD de la Chainlink doar pentru afisare; nicio logica de fonduri nu depinde de el. UI-ul arata varsta pretului si il marcheaza "stale" dupa 3 ore.
- **Ce se intampla daca owner-ul isi pierde cheia?** `renounceOwnership` este dezactivat si transferul se face in doi pasi (`transferOwnership` + `acceptOwnership`), dar cheia pierduta ramane o limita: modelul de incredere este un singur organizator.
- **A fost auditat?** Auto-revizuire (`AUDIT.md`), Slither (fara probleme medii/mari) si teste cu secvente aleatorii care verifica solvabilitatea; nu exista audit extern, verificare formala sau fuzzing ghidat de acoperire (Echidna/Foundry).
