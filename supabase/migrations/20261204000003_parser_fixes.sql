-- InnsideRadar parser: logg av parsing per innhentingskjøring.
-- Idempotent. Edge Function ingest-newsweb faller tilbake til gammel logg hvis denne ikke er kjørt.
alter table public.ingest_runs
  add column if not exists parsed       integer,   -- meldinger parset (parse_status='parsed') i kjøringen
  add column if not exists parse_failed integer;   -- meldinger som feilet i parsing (prøves på nytt, maks 4 forsøk)
