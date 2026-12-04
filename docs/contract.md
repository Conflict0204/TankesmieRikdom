# Datakontrakt InnsideRadar v2 (bindende for alle delsystemer)

Repo: `supabase/` (database + Edge Functions, Deno/TypeScript) og `web/` (Vite + React + TS). Ingen agent committer til git; koordinator gjør det.

## Tabeller (finnes i migrasjon 20261204000001_trades_prices_cron.sql – IKKE endre den)
`insider_messages` (+ parse_status/parse_attempts/parse_error), `insider_trades`, `price_symbols`, `prices`, `issuers`, `watchlist`, `ingest_runs`. Se SQL for kolonner.

## Autentisering av Edge Functions (ingest-newsweb, fetch-prices)
Header `x-ingest-secret`. Funksjonen verifiserer ved å kalle RPC `check_ingest_secret(p_secret)` med service role-klient. Ingen `INGEST_SECRET` env-variabel. `verify_jwt = false` i config.toml.
Kalles uten secret => 401.

## Views (opprettes i migrasjon 20261204000002_signals.sql av signal-agenten; frontend koder mot disse)
Alle `with (security_invoker = true)`, `grant select ... to authenticated`.

### trade_signals  (én rad per handel i insider_trades)
trade_id bigint, message_id int, issuer_id int, issuer_sign text, issuer_name text,
insider_name text, insider_role text, role_class text, related_entity text, is_closely_associated bool,
trade_type text, is_open_market bool, quantity numeric, price numeric, currency text, total_amount numeric,
total_amount_nok numeric  -- = total_amount når currency='NOK', ellers NULL (ukjent, ingen FX i v1)
trade_date date, published_at timestamptz, url text, confidence text, source text,
score int            -- Signalmodell v1 (se under); NULL hvis ikke is_open_market-kjøp
score_breakdown jsonb -- [{"key","label","points","known"}] for alle kriterier, known=false => 0 poeng "ukjent"
qualifies bool       -- is_open_market AND trade_type='buy' AND confidence in ('high','medium')
cluster_buyers_30d int, sells_30d int  -- as-of published_at, rullerende 30 dager, kun info publisert t.o.m. denne meldingen

### Signalmodell v1 (fra spec, kun bekreftede ordinære kjøp rangeres)
+25 role_class in ('ceo','cfo') (én rollebonus) | +20 total_amount_nok > 1 000 000 | +15 holdings økning > 25 % (kun hvis holdings_after og quantity gir før-beholdning; ellers known=false)
+25 >=2 ulike underliggende innsidere (insider_name, ikke nærstående foretak separat) har kjøpt ordinært siste 30 dager inkl. denne | +15 bekreftet ordinært markedskjøp | -25 ordinært innsidesalg i samme selskap siste 30 dager.
Maks 100. Score >= 60 er «sterkt signal» (heuristikk, ikke anbefaling). Ingen fremtidsinformasjon (as-of published_at).

### trade_performance (én rad per qualifying kjøp med kursdekning)
trade_id bigint, issuer_id int, entry_date date  -- første handelsdag med kurs ETTER publiseringsdato (ikke innsiderens kurs)
entry_price numeric -- open på entry_date hvis finnes, ellers close
last_date date, last_price numeric, ret_to_date numeric  -- desimal, 0.05 = +5 %
ret_5d, ret_20d, ret_60d numeric -- close ved N handelsdager etter entry vs entry_price; NULL hvis ikke nådd ennå
n_days int -- antall kursdager siden entry

### issuer_signal_summary (én rad per issuer med minst én handel siste 365 dager)
issuer_id int, sign text, name text, max_score_180d int, last_buy_date date, buyers_30d int, sells_30d int,
buy_value_90d_nok numeric, last_close numeric, last_close_date date, ret_since_last_buy numeric

## Frontend-regler
Mørkt dempet tema (bakgrunn #262626, tekst #BCBCBC, overskrift #FFFFFF, grønn #66865F, blå #6786AF, rød #A66460), norsk bokmål, NOK/norske datoer, europe/oslo. Alltid vis at kjøp/salg og score er parser/heuristikk med lenke til original (url). Tomme data => forklarende tomtilstand, aldri demodata.
