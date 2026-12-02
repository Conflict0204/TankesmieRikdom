# InnsideRadar (TankesmieRikdom)

Privat nettportal for innsidehandler fra Oslo Børs NewsWeb. Kun for to godkjente brukere.

```
supabase/
  migrations/            databaseskjema + RLS
  functions/newsweb-rss  uoffisiell RSS-feed (valgfri, til feed-lesere)
  functions/ingest-newsweb  henter nye meldinger → Postgres (kalles av pg_cron)
  cron.sql.example       oppsett av tidsstyring (kjøres manuelt i SQL Editor)
web/                     Vite + React + TypeScript (hostes på Vercel/Netlify)
```

Dataene kommer fra NewsWebs åpne, udokumenterte JSON-API. Det kan endre seg uten varsel.
Kjøp/salg i appen er en **gjetning** fra meldingstekst – les alltid selve meldingen.

## Oppsett – steg for steg

### 1. Verktøy (Mac)
```bash
brew install supabase/tap/supabase     # Supabase CLI
supabase --version
```
Deno trengs ikke lokalt for deploy.

### 2. Git → GitHub
```bash
cd ~/Dev/120-Privat/009-Aksjer
git remote -v                          # skal vise origin → Conflict0204/TankesmieRikdom
git push -u origin main
```

### 3. Supabase-prosjekt
1. Opprett prosjekt «TankesmieRikdom» på supabase.com (gratis plan holder til å begynne med; velg region nær Norge, f.eks. EU Frankfurt/Stockholm).
2. `supabase login` og deretter `supabase link --project-ref <PROSJEKT-REF>` (ref står i dashboard-URL-en).
3. `supabase db push` – oppretter tabeller og policyer.
4. Auth → Providers → Email: skru **av** «Allow new users to sign up» (gjøres også av `config.toml` lokalt, men sjekk i dashboardet).
5. Auth → Users → **Add user / Invite**: opprett `ken.hellerud@pm.me`. (Uten opprettet bruker får ingen kode, fordi selvregistrering er av.) Når person 2 er klar: opprett bruker her **og** `insert into allowed_emails ...` (se kommentar i migrasjonen).
6. Auth → URL Configuration: sett Site URL til Vercel-adressen når den finnes (og behold `http://localhost:5173`).
7. E-postmalen: standardmalen (uten egen SMTP) sender en **innloggingslenke**, ikke kode – det er greit, appen bruker lenken. Lenken sender deg til *Site URL*, så sett Site URL (og legg til `http://localhost:5173` under Redirect URLs) i Auth → URL Configuration.
   Innebygd e-posttjeneste har lav sendegrense og leverer bare til medlemmer av Supabase-organisasjonen din. Sett opp egen SMTP (f.eks. Resend/Brevo) når person 2 skal inn.

### 4. Deploy funksjoner
```bash
supabase secrets set INGEST_SECRET=$(openssl rand -hex 24)   # noter verdien, trengs i steg 5
supabase functions deploy ingest-newsweb --no-verify-jwt
supabase functions deploy newsweb-rss --no-verify-jwt        # valgfri
supabase secrets set FEED_TOKEN=$(openssl rand -hex 24)      # valgfri, beskytter RSS
```
Første fylling av data (backfill), bytt `<REF>` og `<INGEST_SECRET>`:
```bash
curl -H "x-ingest-secret: <INGEST_SECRET>" "https://<REF>.supabase.co/functions/v1/ingest-newsweb?days=30"
```

### 5. Tidsstyring
Åpne `supabase/cron.sql.example`, bytt placeholder-verdiene og kjør i SQL Editor. Ikke commit den med ekte hemmelighet.

### 6. Frontend lokalt
```bash
cd web
cp .env.example .env.local     # fyll inn URL og anon-nøkkel (Project Settings → API)
npm install
npm run dev                    # http://localhost:5173
```

### 7. Hosting (Vercel, gratis Hobby – privat bruk)
1. Opprett konto på vercel.com med GitHub-innlogging.
2. Add New → Project → velg `TankesmieRikdom`. **Root Directory: `web`**. Framework: Vite.
3. Environment Variables: `VITE_SUPABASE_URL` og `VITE_SUPABASE_ANON_KEY`.
4. Deploy. Hver push til `main` bygger automatisk.
5. Legg Vercel-adressen inn i Supabase Auth → URL Configuration.

## Sikkerhet
- `service_role`-nøkkel brukes aldri i `web/` og committes aldri.
- All dataaksess i nettleseren går via RLS: kun e-poster i `allowed_emails` ser data.
- `ingest-newsweb` krever `x-ingest-secret`.

## Videre
Parsing av faktisk handel (kjøp/salg, antall, kurs) fra meldingstekst/vedlegg, kursdata, varsling (e-post/Telegram), backtesting.
