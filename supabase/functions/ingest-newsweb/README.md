# ingest-newsweb

Henter innsidehandler (kategori 1102) fra Oslo Børs NewsWeb, lagrer meldingene i
`insider_messages`, laster ned vedlegg (KRT-1500 / MAR-vedlegg som PDF), parser dem
med `_shared/parse.ts` og upserter resultatet i `insider_trades`.

## Autentisering

Header `x-ingest-secret` valideres mot RPC `check_ingest_secret` (Vault-hemmelighet,
service role-klient). Ingen `INGEST_SECRET` i env. `verify_jwt = false`.
Uten eller med feil header returneres 401.

## Parametre (query)

| param        | default | beskrivelse |
|--------------|---------|-------------|
| `days`       | 2       | hvor mange dager bakover meldingslisten hentes / reparse velger |
| `category`   | 1102    | NewsWeb-kategori |
| `dry`        | 0       | `1` = parse og returner resultat, skriver ingenting til DB |
| `reparse`    | 0       | `1` = hopp over listing, velg alle meldinger siste `days` dager på nytt |
| `limit`      | 20      | maks meldinger som parses per kall |
| `budget_ms`  | 40000   | veggklokkebudsjett (maks 100000) |

Eksempler:

- Cron: `?days=2`
- Backfill: `?reparse=1&days=60`, kall gjentatte ganger til `remaining` er 0
- Prøvekjøring: `?dry=1&days=7`

## Oppførsel

1. Auth, deretter ny meldingsliste lagres (hoppes over ved `reparse=1`).
2. Kandidater: `parse_status = 'pending'` eller (`failed` og `parse_attempts < 4`),
   ved `reparse=1` alle meldinger i perioden.
3. Per melding: maks 8 PDF-vedlegg, 15 s timeout, maks 3 MB per PDF. Tekst hentes med
   `npm:unpdf`. En dårlig PDF stopper aldri kjøringen (try/catch per vedlegg og melding).
4. Resultat upsertes på `(message_id, seq)`; overskytende seq slettes. Kjøring to
   ganger gir samme rader.
5. Status settes til `parsed`, `no_trades` eller `failed` (med `parse_error` og
   `parse_attempts`). Midlertidige nedlastingsfeil gir `failed` slik at de prøves igjen.
6. Korreksjoner og duplikater (`_shared/reconcile.ts`):
   - En korrigeringsmelding med handler erstatter originalen: originalens
     `insider_trades` slettes og originalen får `parse_status='no_trades'`,
     `parse_error='Erstattet av korrigering N'`.
   - Samme transaksjon i flere meldinger (f.eks. norsk og engelsk versjon) beholdes
     bare i den eldste meldingen; de andre får `no_trades` / `Duplikat av melding N`.
   Dermed finnes hver reell transaksjon én gang, og views trenger ikke filtrere på `corrected_by`.
7. `ingest_runs` logges som før (`parsed` og `parse_failed` krever migrasjon 0003;
   uten kolonnene faller koden tilbake til gamle felt).

## Kilder og confidence

KRT-1500-skjema (source=form, normalt high) > MAR/ESMA-vedlegg (source=form, maks
medium, high hvis meldingsteksten bekrefter antall og pris) > meldingstekst
(source=body, maks medium). Ukjent er null, aldri 0. `is_open_market` er kun true
for kjøp/salg uten opsjonsprogram, aksjeinstrument, ikke XOFF, uten indikatorord og med
confidence over low.

## CPU-grense

Edge Functions har ca. 2 s CPU per kall. Parsing koster ca. 50 ms CPU per melding,
derfor `limit=20`. Større backfill gjøres med flere kall.

## Kjente begrensninger

- Tabell-PDF-er (AF Gruppen, Mowi, SpareBank 1 Østlandet sparing) parses ikke.
- Annex-parseren støtter ikke layout-varianten og ikke norsk annex.
- Maks 8 vedlegg per melding (resten ignoreres).
- Rolle for datterselskap ("CEO Telenor Sweden") blir `ceo`.
- Opsjonsfelt 2.5.1 = Ja på ordinært kjøp gir falsk negativ `is_open_market`.
- XOFF-kjøp behandles konservativt som ikke åpent marked.
- Round-trip (kjøp og salg samme dag, samme volum) ekskluderes fra open market.

## Test

`deno test --allow-read supabase/functions/_shared/parse.test.ts`
