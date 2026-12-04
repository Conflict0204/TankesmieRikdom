#!/usr/bin/env bash
# Ett-trinns deploy av InnsideRadar til Supabase + GitHub.
# Kjøres fra Mac-terminalen:  ./scripts/deploy.sh
# Forutsetter: Supabase CLI innlogget og prosjektet linket (du har allerede gjort `supabase login` og `supabase link`).
set -euo pipefail
cd "$(dirname "$0")/.."

command -v supabase >/dev/null || { echo "Mangler Supabase CLI: brew install supabase/tap/supabase"; exit 1; }

echo "==> 1/4 Database: migrasjoner (skjema, views, cron, Vault-hemmelighet)"
supabase db push --linked --yes

echo "==> 2/4 Edge Functions"
supabase functions deploy ingest-newsweb --no-verify-jwt
supabase functions deploy fetch-prices   --no-verify-jwt
supabase functions deploy newsweb-rss    --no-verify-jwt

# Beskytt RSS-feeden med et token (settes bare første gang, roteres ikke ved ny kjøring)
if ! supabase secrets list 2>/dev/null | grep -q FEED_TOKEN; then
  supabase secrets set FEED_TOKEN="$(openssl rand -hex 24)"
  echo "FEED_TOKEN satt (kun lagret i Supabase)."
fi

echo "==> 3/4 Git: hent GitHubs første commit (kun README) og slå sammen uten å overskrive"
git fetch origin
if ! git merge-base --is-ancestor origin/main HEAD 2>/dev/null; then
  git merge origin/main --allow-unrelated-histories -s ours -m "Slå sammen med GitHubs initiale commit" 
fi

echo "==> 4/4 Push til GitHub"
git push -u origin main

echo
echo "Ferdig. Si fra til Claude – resten (Auth-oppsett, Vercel, første datainnhenting) gjøres i nettleseren."
