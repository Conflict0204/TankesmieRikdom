# InnsideRadar (TankesmieRikdom)

Privat nettportal for innsidehandler (meldepliktig handel for primærinnsidere) fra Oslo Børs NewsWeb. Kun for godkjente e-poster (`allowed_emails`). Dette er et analyseverktøy, ikke finansiell rådgivning; all faktisk handel gjøres manuelt.

## Arkitektur
```
NewsWeb (api3.oslo.oslobors.no)            Yahoo Finance chart-API (uoffisiell, privat bruk)
        │  pg_cron hvert 10. min                 │  pg_cron hverdager 17:30 og 18:30 UTC
        ▼                                        ▼
Edge Function ingest-newsweb  ──►  Postgres  ◄── Edge Function fetch-prices
  (liste, tekst, KRT-1500-PDF → parser)   │
                                          │  views: trade_signals, trade_performance, issuer_signal_summary
                                          ▼
                      Vite + React (Vercel) ── Supabase Auth (e-postlenke) + RLS
```
- `supabase/migrations/` skjema, RLS, cron og Vault-hemmelighet (`ingest_secret` genereres i databasen og skrives aldri ut).
- `supabase/functions/_shared/parse.ts` deterministisk parser for KRT-1500-skjema (PDF), MAR-vedlegg og meldingstekst. Tester: `deno test --allow-read supabase/functions/_shared/parse.test.ts` (eller Node 22: `node --experimental-strip-types --test`).
- `supabase/functions/newsweb-rss` valgfri RSS 2.0-feed (beskyttet med `FEED_TOKEN`).
- `supabase/tests/run_signals_test.sh` SQL-tester for signalmodellen (krever lokal Postgres).
- `docs/contract.md` datakontrakt mellom database og frontend. `web/` frontend.

## Deploy
```bash
./scripts/deploy.sh        # db push, tre Edge Functions, FEED_TOKEN, git push
```
Deretter (nettleser): Supabase Auth → URL Configuration (Site URL = Vercel-adressen), opprett bruker, Vercel-prosjekt med Root Directory `web` og miljøvariablene `VITE_SUPABASE_URL` og `VITE_SUPABASE_ANON_KEY`.
Første backfill: kall `ingest-newsweb?days=60&reparse=1` gjentatte ganger til `remaining` er 0 (header `x-ingest-secret` hentes fra Vault i SQL Editor via `net.http_post`).
Legg til person nr. 2: opprett bruker i Auth → Users og `insert into allowed_emails values ('<epost med små bokstaver>')`. Innebygd Supabase-e-post leverer bare til org-medlemmer; sett opp egen SMTP (f.eks. Resend) først.

## Sikkerhet
- Nettleseren bruker kun anon-nøkkel; all lesing går via RLS (`is_allowed()`). `service_role` brukes aldri i `web/`.
- Edge Functions som kalles av cron krever `x-ingest-secret`, verifisert mot Vault via RPC.
- Ingen hemmeligheter i repoet. Lokal `Development Environment Configuration.txt` er ignorert.

## Kjente begrensninger
- NewsWebs JSON-API er åpent men udokumentert; kan endres uten varsel.
- Kurser fra Yahoo er uoffisielle (ca. 93 % av selskapene har dekning), uten utbytte/splitt-justering. Kun privat bruk.
- Parser: «kjøp/salg» og «ordinært markedskjøp» er parsing av skjema/tekst med confidence-merking; les alltid originalmeldingen (lenke i appen). Tabell-PDF-er og noen skjema-maler parses ikke.
- Signalmodellen (maks 100, ≥60 fremheves) er en hypotese, ikke validert, og ikke en kjøpsanbefaling. Utenlandsk valuta konverteres ikke (NOK-kriterier gir «ukjent»).
- Ikke bygget: backtest, virtuell portefølje, Telegram/e-postvarsling.
