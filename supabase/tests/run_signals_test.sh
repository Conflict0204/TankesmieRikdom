#!/usr/bin/env bash
# Kjører SQL-testene for signal-viewene mot en lokal, vanlig Postgres (ikke Supabase).
# Bruk:  PGHOST=/tmp PGPORT=5433 PGUSER=postgres supabase/tests/run_signals_test.sh
# Oppretter databasen $TEST_DB (default signals_test) på nytt hver gang. Rører ingen Supabase-prosjekter.
# pg_cron/pg_net-linjene (create extension) filtreres bort fra migrasjonene og erstattes av stubs.sql.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$here/../migrations"
db="${TEST_DB:-signals_test}"

psql -d postgres -v ON_ERROR_STOP=1 -q -c "drop database if exists $db" -c "create database $db"
run() { psql -d "$db" -v ON_ERROR_STOP=1 -q "$@"; }

run -f "$here/stubs.sql"
for f in 20261202000001_schema.sql 20261204000001_trades_prices_cron.sql 20261204000002_signals.sql; do
  grep -v -E '^create extension if not exists (pg_cron|pg_net);' "$mig/$f" | run -f -
done
run -f "$here/signals_test.sql"
run -f "$here/signals_perf.sql"
