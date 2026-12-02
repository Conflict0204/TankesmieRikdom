-- InnsideRadar: grunnskjema.
-- Tilgang: kun e-poster i public.allowed_emails kan lese/skrive. Selvregistrering skrus av i Supabase Auth.

create table public.allowed_emails (
  email text primary key check (email = lower(email))
);

insert into public.allowed_emails (email) values ('ken.hellerud@pm.me');
-- Legg til person nr. 2 senere:
-- insert into public.allowed_emails (email) values ('<epost-med-små-bokstaver>');

create or replace function public.is_allowed()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.allowed_emails
    where email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

create table public.issuers (
  issuer_id   integer primary key,       -- NewsWeb issuerId
  sign        text,                      -- ticker, f.eks. AKER
  name        text not null,
  updated_at  timestamptz not null default now()
);
create index issuers_sign_idx on public.issuers (sign);

create table public.insider_messages (
  message_id        integer primary key, -- NewsWeb messageId
  news_id           integer,
  issuer_id         integer references public.issuers (issuer_id),
  issuer_sign       text,
  issuer_name       text,
  title             text not null,
  category_id       integer not null default 1102,
  published_at      timestamptz not null,
  num_attachments   integer not null default 0,
  is_correction     boolean not null default false,
  corrects_message  integer,
  body              text,
  -- Heuristikk fra meldingsteksten, IKKE verifisert: 'buy' | 'sell' | 'unclear'
  direction_guess   text check (direction_guess in ('buy','sell','unclear')),
  url               text generated always as ('https://newsweb.oslobors.no/message/' || message_id) stored,
  fetched_at        timestamptz not null default now()
);
create index insider_messages_published_idx on public.insider_messages (published_at desc);
create index insider_messages_issuer_idx on public.insider_messages (issuer_id, published_at desc);

-- Felles watchlist (begge brukere ser og endrer samme liste).
create table public.watchlist (
  issuer_id  integer primary key references public.issuers (issuer_id) on delete cascade,
  added_by   text,
  added_at   timestamptz not null default now()
);

-- Logg fra innhentingen, så feil er synlige i appen.
create table public.ingest_runs (
  id           bigint generated always as identity primary key,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  fetched      integer,
  inserted     integer,
  error        text
);

alter table public.allowed_emails   enable row level security;
alter table public.issuers          enable row level security;
alter table public.insider_messages enable row level security;
alter table public.watchlist        enable row level security;
alter table public.ingest_runs      enable row level security;

-- allowed_emails: ingen policy => ingen tilgang for klienter (kun service role / security definer).
create policy issuers_read   on public.issuers          for select to authenticated using (public.is_allowed());
create policy messages_read  on public.insider_messages for select to authenticated using (public.is_allowed());
create policy runs_read      on public.ingest_runs      for select to authenticated using (public.is_allowed());
create policy watchlist_read on public.watchlist        for select to authenticated using (public.is_allowed());
create policy watchlist_add  on public.watchlist        for insert to authenticated with check (public.is_allowed());
create policy watchlist_del  on public.watchlist        for delete to authenticated using (public.is_allowed());

-- Aktivitetsanalyse per selskap (antall meldinger siste 30/90/365 dager).
-- security_invoker => RLS på underliggende tabeller gjelder.
create view public.issuer_activity with (security_invoker = true) as
select
  i.issuer_id,
  i.sign,
  i.name,
  count(m.*) filter (where m.published_at >= now() - interval '30 days')  as msgs_30d,
  count(m.*) filter (where m.published_at >= now() - interval '90 days')  as msgs_90d,
  count(m.*) filter (where m.published_at >= now() - interval '365 days') as msgs_365d,
  count(m.*) filter (where m.published_at >= now() - interval '90 days' and m.direction_guess = 'buy')  as buy_guess_90d,
  count(m.*) filter (where m.published_at >= now() - interval '90 days' and m.direction_guess = 'sell') as sell_guess_90d,
  max(m.published_at) as last_message_at
from public.issuers i
left join public.insider_messages m on m.issuer_id = i.issuer_id
group by i.issuer_id, i.sign, i.name;

grant select on public.issuer_activity to authenticated;
grant select on public.issuers, public.insider_messages, public.ingest_runs to authenticated;
grant select, insert, delete on public.watchlist to authenticated;
