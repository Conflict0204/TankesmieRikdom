# newsweb-rss

Uoffisiell RSS-feed fra Oslo Børs NewsWeb (bruker det åpne JSON-API-et nettsiden selv bruker).
API-et er udokumentert og kan endres uten varsel.

## Deploy
```bash
supabase functions deploy newsweb-rss --no-verify-jwt
supabase secrets set FEED_TOKEN=<lang-tilfeldig-streng>   # valgfritt, anbefalt
```

## Bruk
`https://<prosjekt>.supabase.co/functions/v1/newsweb-rss?category=1102&token=<FEED_TOKEN>`

| Param | Default | Beskrivelse |
|---|---|---|
| category | 1102 | NewsWeb-kategori (1102 = innsidehandel) |
| issuer | – | Ticker, f.eks. AKER |
| days | 7 | Dager bakover (maks 90) |
| limit | 50 | Maks elementer (maks 200) |
| lang | en | `en` / `no` kategorinavn |
| token | – | Må matche FEED_TOKEN hvis satt |

## Lokal test
```bash
supabase functions serve newsweb-rss --no-verify-jwt
curl "http://localhost:54321/functions/v1/newsweb-rss?issuer=AKER"
```
