# InnsideRadar – web

Vite + React + TypeScript. Dashbord for innsidehandler fra Oslo Børs (privat, to brukere). Innlogging med Supabase e-postlenke; all lesing går via RLS med anon-nøkkelen. `service_role` brukes aldri her.

Sider (hash-ruting, ingen ekstra bibliotek): `#/oversikt`, `#/handler`, `#/handler/uparsede`, `#/analyse[/<issuer_id>]`, `#/aksjer`, `#/drift`.

## Miljøvariabler

| Variabel | Hvor | Beskrivelse |
|---|---|---|
| `VITE_SUPABASE_URL` | `.env.local` / Vercel | Prosjekt-URL, `https://<ref>.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | `.env.local` / Vercel | Anon/publishable-nøkkel (laget for nettleseren) |
| `VITE_MOCK` | kun `.env.local`, kun `npm run dev` | `1` bytter til syntetiske data (ingen innlogging) for å se UI-et før databaseviewene finnes. Ignoreres i `npm run build`: mock-koden er ikke med i produksjonsbygget. |
| `VITE_MOCK_SCENARIO` | kun dev + `VITE_MOCK=1` | `error` eller `stale` for å se feil-/utdatert-varsling |

Aldri legg `service_role`-nøkkel eller andre hemmeligheter i `web/`.

```bash
cp .env.example .env.local     # fyll inn URL og anon-nøkkel
npm install
npm run dev                    # http://localhost:5173
VITE_MOCK=1 npm run dev        # med mock-data (kun dev)
npm run build                  # tsc -b && vite build
```

## Databasekontrakt

Appen leser (se `docs/contract.md`): views `trade_signals`, `trade_performance`, `issuer_signal_summary`, `issuer_activity`; tabeller `insider_messages`, `insider_trades` (kun `parser_version`), `issuers`, `watchlist` (lese/legge til/slette), `ingest_runs`, `price_symbols`, `prices`. Mangler et view, viser hver seksjon en feilmelding som sier det, i stedet for å kræsje.

## Tema

Mørkt, dempet tema er standard (bakgrunn #262626). «Lyst» og «System» kan velges med bryteren i toppen; valget lagres i `localStorage` (med try/catch).
