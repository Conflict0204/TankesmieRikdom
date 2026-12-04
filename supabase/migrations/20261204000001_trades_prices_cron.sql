-- InnsideRadar v2: strukturerte handler, kurser, hemmelighet i Vault og tidsstyring.
-- Alt her er idempotent nok til å kjøres én gang via `supabase db push`.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- ---------------------------------------------------------------------------
-- 1. Strukturerte handler (én rad per transaksjon i en melding / KRT-1500-skjema)
-- ---------------------------------------------------------------------------
create table public.insider_trades (
  id                    bigint generated always as identity primary key,
  message_id            integer not null references public.insider_messages (message_id) on delete cascade,
  issuer_id             integer references public.issuers (issuer_id),
  seq                   integer not null default 1,        -- rekkefølge innen meldingen
  insider_name          text,                              -- primærinnsider (fullt navn)
  insider_role          text,                              -- stilling/rolle, slik den står i kilden
  role_class            text check (role_class in ('ceo','cfo','board','other_exec','other','unknown')),
  related_entity        text,                              -- nærstående foretak/person hvis relevant
  is_closely_associated boolean not null default false,
  trade_type            text not null default 'unknown'
                        check (trade_type in ('buy','sell','subscription','allocation','exercise','gift','pledge','other','unknown')),
  is_open_market        boolean not null default false,    -- bekreftet ordinært markedskjøp/-salg (ikke opsjon/tildeling/emisjon)
  option_program        boolean,                           -- skjemafelt 2.5.1
  instrument            text,
  isin                  text,
  currency              text,
  price                 numeric,                           -- snittpris per enhet
  quantity              numeric,                           -- aggregert volum
  total_amount          numeric,                           -- total sum i original valuta
  holdings_after        numeric,                           -- beholdning etter handel, hvis oppgitt i tekst
  trade_date            date,
  venue                 text,
  source                text not null check (source in ('form','body')),   -- fra KRT-1500 PDF eller meldingstekst
  confidence            text not null check (confidence in ('high','medium','low')),
  parser_version        text not null,
  evidence              text,                              -- kort tekstutdrag/feltverdier parseren bygde på
  parsed_at             timestamptz not null default now(),
  unique (message_id, seq)
);
create index insider_trades_issuer_idx on public.insider_trades (issuer_id, trade_date desc);
create index insider_trades_date_idx   on public.insider_trades (trade_date desc);

-- Sporing av hva som er forsøkt parset (slik at feil ikke prøves i det uendelige).
alter table public.insider_messages
  add column if not exists parse_status   text not null default 'pending'
    check (parse_status in ('pending','parsed','no_trades','failed')),
  add column if not exists parse_attempts integer not null default 0,
  add column if not exists parse_error    text;
create index insider_messages_parse_idx on public.insider_messages (parse_status) where parse_status in ('pending','failed');

-- ---------------------------------------------------------------------------
-- 2. Kurser
-- ---------------------------------------------------------------------------
create table public.price_symbols (
  issuer_id   integer primary key references public.issuers (issuer_id) on delete cascade,
  symbol      text not null,                 -- f.eks. AKER.OL
  source      text not null default 'yahoo',
  active      boolean not null default true,
  last_ok_at  timestamptz,
  last_error  text
);

create table public.prices (
  issuer_id   integer not null references public.issuers (issuer_id) on delete cascade,
  trade_date  date    not null,
  open        numeric,
  close       numeric not null,
  volume      numeric,
  currency    text,
  source      text    not null default 'yahoo',
  fetched_at  timestamptz not null default now(),
  primary key (issuer_id, trade_date)
);

-- ---------------------------------------------------------------------------
-- 3. RLS: kun e-poster i allowed_emails får lese. Skriving kun via service role.
-- ---------------------------------------------------------------------------
alter table public.insider_trades enable row level security;
alter table public.price_symbols  enable row level security;
alter table public.prices         enable row level security;
create policy trades_read  on public.insider_trades for select to authenticated using (public.is_allowed());
create policy symbols_read on public.price_symbols  for select to authenticated using (public.is_allowed());
create policy prices_read  on public.prices         for select to authenticated using (public.is_allowed());
grant select on public.insider_trades, public.price_symbols, public.prices to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Innhentingshemmelighet: genereres i databasen og skrives aldri ut for hånd.
--    Cron leser den fra Vault; Edge Functions sjekker den via check_ingest_secret().
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'ingest_secret') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'ingest_secret',
      'Deles mellom pg_cron og Edge Functions (ingest-newsweb, fetch-prices)'
    );
  end if;
end $$;

create or replace function public.check_ingest_secret(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = public, vault
as $$
  select p_secret is not null and exists (
    select 1 from vault.decrypted_secrets
    where name = 'ingest_secret' and decrypted_secret = p_secret
  );
$$;
revoke all on function public.check_ingest_secret(text) from public, anon, authenticated;
grant execute on function public.check_ingest_secret(text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Tidsstyring (pg_cron -> Edge Functions)
-- ---------------------------------------------------------------------------
select cron.schedule(
  'ingest-newsweb',
  '*/10 * * * *',
  $cron$
  select net.http_post(
    url := 'https://eljmfdceqdqoqhwvktdk.supabase.co/functions/v1/ingest-newsweb?days=2',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-ingest-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'ingest_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
  $cron$
);

-- Kurser: hverdager kl. 17:30 og 18:30 UTC (etter børsslutt i både sommer- og vintertid).
select cron.schedule(
  'fetch-prices',
  '30 17,18 * * 1-5',
  $cron$
  select net.http_post(
    url := 'https://eljmfdceqdqoqhwvktdk.supabase.co/functions/v1/fetch-prices',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-ingest-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'ingest_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
  $cron$
);
