# fetch-prices

Henter daglige kurser (open/close/volum) for aktive `price_symbols` og lagrer dem i `public.prices`.
Brukes av `trade_performance` og `issuer_signal_summary` (se `supabase/migrations/20261204000002_signals.sql`).

## Kilde: Yahoo Finance chart-endepunkt (uoffisielt)

`https://query1.finance.yahoo.com/v8/finance/chart/<TICKER>.OL?interval=1d&range=1y` (og `query2`, brukes vekselvis).
Ingen nøkkel, ingen avtale, budsjett 0 kr. Oslo Børs, Euronext Expand og Euronext Growth ligger alle som `<TICKER>.OL`,
og NewsWeb sin `issuerSign` er identisk med Yahoo-tickeren for nesten alle selskaper.

Kilden ligger bak grensesnittet `PriceSource` (`source.ts`). Å bytte leverandør = ny klasse + én linje i `createSource()`;
`index.ts`, `core.ts`, databasen og viewene berøres ikke. `price_symbols.source` / `prices.source` bærer kildenavnet.

### Testet 2026-12-04 (fra skybasert container, ikke fra Supabase)
* Mot alle 157 ulike `issuerSign` i NewsWeb-kategori 1102 (innsidehandel) siste tre måneder: **146 OK (93 %)**, 11 ga 404.
  Alle 146 hadde valuta NOK og børskode OSL, og selskapsnavnet hos Yahoo stemte med NewsWeb (stikkprøver: AKER, EQNR, NAS, MOWI,
  VAR, HBC, MAS, INDCT, NOFIN, BORR, ZAL, KOG, TEL osv.). 1 år historikk = ca. 251 handelsdager per symbol.
* Uten dekning (404): `TORM` (Nasdaq København), `DFDS` (København), `ASCHO` (Schouw, København), `AIRX`, `NGS`, `EISP`, `ACGHO`,
  `OCY` (Ocean Yield, avnotert), `PPCL`, `MMPR`, `SERHO`. Trolig utenlandske primærnoteringer, avnoterte selskaper og
  unoterte utstedere (ikke verifisert enkeltvis) som melder innsidehandel uten å ha en kurs hos Yahoo.
* Tynne serier (få dager siste måned): `ZAL`, `CADLR` (gammel ticker for Cadeler, nå `CDLR`), `HEDER`, `ELMRA` (trolig nylig
  notert/avnotert). De er ikke feil, bare korte serier; `entry_date` finnes først når det kommer kurs etter publiseringsdato.
* Stooq (`stooq.com/q/d/l/?s=eqnr.no`) ble også forsøkt: svarer med JavaScript-utfordring (proof-of-work) fra server, altså ikke brukbar
  uten nettleser, og Oslo-dekning er uklar. Betalte/nøkkelkilder (Alpha Vantage, Twelve Data, EODHD, Euronext) er ikke testet fordi
  kravet er null kostnad uten avtale.

## Hva funksjonen gjør
1. Auth: header `x-ingest-secret` sjekkes mot RPC `check_ingest_secret` (service role-klient). Ellers `401`. `verify_jwt = false`.
2. Oppretter manglende `price_symbols` for alle issuers som har handler i `insider_trades` eller står i `watchlist`
   (`<sign>.OL`, kilde `yahoo`; finnes raden fra før røres den ikke, heller ikke hvis den er manuelt deaktivert). Issuers uten gyldig
   `sign` får ingen symbol (og dermed ingen kurs).
3. Henter kurser for `active = true`, eldst oppdatert først (aldri oppdatert først). Første gang: 1 år. Deretter fra siste lagrede dato
   minus 5 dagers overlapp (retter dagens delvise bar). Upsert på `(issuer_id, trade_date)`. Valuta lagres per rad.
   Dagens bar droppes før kl. 17:00 Oslo-tid (børsen kan fortsatt være åpen).
4. Maks 3 samtidige forespørsler, 350 ms pause per arbeider, tidsbudsjett 40 s per kjøring. Det som ikke rakk det, tas av neste kjøring
   (cron kjører 17:30 og 18:30 UTC). Symboler som ble OK-oppdatert siste 3 timer hoppes over (andre cron-kjøring blir derfor en
   gjentakelse bare for de som feilet/ikke rakk det).
5. Oppdaterer `last_ok_at`/`last_error`. 404 («Not Found») og tom full backfill teller i `fail_count`; ved 6 på rad settes
   `active = false` og `last_error` = «Deaktivert: ...». Midlertidige feil (nettverk, 5xx, 429) endrer ikke `fail_count`.
   To 429 i samme kjøring stopper kjøringen (circuit breaker).

Parametere: `?issuer_id=<id>` (kun ett selskap, ignorerer «fersk»-hopp), `?dry=1` (skriver ingenting; henter og viser hva som ville blitt lagret,
men kun for symboler som allerede finnes), `?backfill=1` (hent 1 år på nytt, retter historikk), `?force=1`.

## Manglende dekning vises, aldri fylles
* Selskap uten kurs: `price_symbols.last_error` forklarer, `active=false` etter gjentatte 404, og det finnes ingen rader i `prices`.
  Da gir `trade_performance` ingen rad og `issuer_signal_summary` har `last_close`, `ret_since_last_buy` = NULL. Frontend skal vise «ingen kursdata».
* Hull (helligdager, handelsstopp, manglende dager hos kilden) blir stående som hull. Det interpoleres ikke. `ret_5d/20d/60d` regnes på
  «N rader i prices etter entry», ikke kalenderdager, så et hull forskyver målepunktet med en dag.
* Reaktivering etter at et symbol er rettet (f.eks. nytt tickernavn):
  `update price_symbols set symbol='NY.OL', active=true, fail_count=0, last_error=null where issuer_id=<id>;`

## Vilkår og forbehold (må vurderes av eier)
* Yahoo-endepunktet er **ikke et offisielt, dokumentert API**. Yahoos vilkår er ikke gjennomgått her; slike uoffisielle endepunkt er normalt kun ment for personlig bruk, og
  endepunktet kan endres, strupes eller stenges uten varsel. Dataene er forsinket/uten garanti og kan inneholde feil; ikke bruk til
  handelsbeslutninger uten kontroll, og ikke videreformidle dem.
* Bruk her: privat portal, to brukere, én innhenting per hverdag (ca. 150 forespørsler), ingen videresalg og ingen offentlig visning.
  Juridisk vurdering av vilkårene er ikke gjort; det er eiers ansvar å godta risikoen eller bytte kilde (grensesnittet er laget for det).
* Oslo Børs/Euronext har selv rettigheter til kursdata; en avtale med dem eller en betalt leverandør er veien hvis bruken noen gang
  blir mer enn privat.

## Kvoter og kjente risikoer
* Ingen offisiell kvote. Under testingen (157 + ~25 forespørsler fra én IP på kort tid) ble det observert én enkelt `429` på et
  kall rett etter at coverage-testen var kjørt; den gikk over av seg selv. Kjøringer med 3 samtidige og pause ga ingen 429 (11 symboler på 1,9 s). Kjøring fra Supabase-IP-er er **ikke** testet; hvis Yahoo blokkerer disse, vil `last_error` vise «429»
  / «HTTP 4xx» og funksjonen stopper pent. Da må kilden byttes (PriceSource).
* Kurser er rå `close` fra Yahoo (justert for splitt, ikke for utbytte). Etter en splitt er tidligere lagrede dager gamle/ujusterte
  inntil `?backfill=1` kjøres. Utbytte gir et lite avvik i avkastning.
* Supabase Edge Functions har CPU-tak (gratisnivå ca. 2 s CPU / 150 s veggklokke per kall). Tidsbudsjettet 40 s er satt for veggklokke;
  CPU-bruken er ikke målt på Supabase. Første fulle backfill (ca. 150 symboler × 1 år) kan trenge flere kjøringer; kjør
  funksjonen manuelt til `remaining` er 0.

## Tester
* `core_test.ts` (Deno): ren logikk + mot ekte Yahoo med `LIVE=1`:
  `LIVE=1 deno test --allow-net --allow-env supabase/functions/fetch-prices/`
* Ende-til-ende mot ekte Postgres + PostgREST med ekte Yahoo er kjørt lokalt (se rapport), ikke mot Supabase.
