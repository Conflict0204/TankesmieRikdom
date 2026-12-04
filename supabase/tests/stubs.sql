-- Minimale stubs slik at migrasjonene kan kjøres på vanlig Postgres (ikke Supabase).
-- KUN for lokal testing. Brukes ikke i produksjon.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon')          then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role')  then create role service_role nologin bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator login noinherit; end if;
end $$;
alter role service_role bypassrls;   -- også hvis rollen fantes fra før
grant anon, authenticated, service_role to authenticator;
-- Som i Supabase: service_role får alt på nye tabeller i public (RLS omgås via bypassrls).
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

create schema auth;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

create schema vault;
create table vault.secrets (id uuid primary key default gen_random_uuid(), name text, secret text, description text);
create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;
create function vault.create_secret(p_secret text, p_name text default null, p_desc text default null)
returns uuid language sql as $$
  insert into vault.secrets (name, secret, description) values (p_name, p_secret, p_desc) returning id
$$;

create schema cron;
create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint language sql as $$ select 1::bigint $$;
create schema net;
create function net.http_post(url text, headers jsonb default null, body jsonb default null, timeout_milliseconds int default null)
returns bigint language sql as $$ select 1::bigint $$;
