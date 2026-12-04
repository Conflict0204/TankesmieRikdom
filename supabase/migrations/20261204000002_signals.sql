-- InnsideRadar: signalmodell v1, kursavkastning og selskapssammendrag.
-- Views følger docs/contract.md (kolonnenavn/typer/semantikk). Alle er security_invoker, slik at
-- RLS (is_allowed()) på insider_trades / insider_messages / prices gjelder for innlogget bruker.
--
-- Valg der kontrakten er åpen (se også supabase/functions/fetch-prices/README.md):
--  * Signalmodellen regnes as-of published_at (meldingens publiseringstidspunkt). En senere publisert
--    handel kan aldri påvirke score/klynge/salg for en tidligere publisert handel.
--  * «Ordinær handel» i klynge/salg-tellingene = is_open_market AND trade_type in ('buy','sell') AND
--    confidence in ('high','medium') (samme tillitskrav som `qualifies`).
--  * Ulike innsidere telles på lower(btrim(insider_name)) (primærinnsider). Nærstående foretak
--    (related_entity) telles dermed ikke som egen innsider. Handler uten insider_name teller ikke som
--    «andre innsidere», og gir 0 poeng / known=false på klynge-kriteriet for egen handel.
--  * Vinduet er published_at i [denne.published_at - 30 dager, denne.published_at] (begge inkl.).
--  * score = sum av poeng, begrenset til 0..100. score_breakdown er '[]' for rader uten score.

-- Hjelpekolonne for fetch-prices: antall påfølgende 404 før symbolet deaktiveres.
alter table public.price_symbols add column if not exists fail_count integer not null default 0;

-- Ingen nye indekser nødvendig for klynge-oppslaget (insider_messages_issuer_idx dekker
-- (issuer_id, published_at), og insider_trades har unique(message_id, seq)). Se supabase/tests.

-- ---------------------------------------------------------------------------
-- 1. trade_signals: én rad per rad i insider_trades
-- ---------------------------------------------------------------------------
create or replace view public.trade_signals with (security_invoker = true) as
with base as (
  select
    t.id                                   as trade_id,
    t.message_id,
    coalesce(m.issuer_id, t.issuer_id)     as issuer_id,
    coalesce(i.sign, m.issuer_sign)        as issuer_sign,
    coalesce(i.name, m.issuer_name)        as issuer_name,
    t.insider_name,
    t.insider_role,
    t.role_class,
    t.related_entity,
    t.is_closely_associated,
    t.trade_type,
    t.is_open_market,
    t.quantity,
    t.price,
    t.currency,
    t.total_amount,
    case when upper(btrim(t.currency)) = 'NOK' then t.total_amount end as total_amount_nok,
    t.trade_date,
    m.published_at,
    m.url,
    t.confidence,
    t.source,
    t.holdings_after,
    nullif(lower(btrim(t.insider_name)), '') as ikey,
    (t.is_open_market and t.trade_type = 'buy')                                       as is_scored,
    (t.is_open_market and t.trade_type = 'buy' and t.confidence in ('high', 'medium')) as qualifies,
    (t.is_open_market and t.trade_type in ('buy', 'sell') and t.confidence in ('high', 'medium')) as is_ordinary
  from public.insider_trades t
  join public.insider_messages m on m.message_id = t.message_id
  left join public.issuers i on i.issuer_id = coalesce(m.issuer_id, t.issuer_id)
),
cl as (
  select b.*, c.buyers, c.sellers
  from base b
  cross join lateral (
    select
      count(distinct x.k) filter (where x.typ = 'buy')  as buyers,
      count(distinct x.k) filter (where x.typ = 'sell') as sellers
    from (
      -- andre ordinære handler i samme selskap publisert t.o.m. denne meldingen, siste 30 dager
      select nullif(lower(btrim(tb.insider_name)), '') as k, tb.trade_type as typ
      from public.insider_messages mb
      join public.insider_trades tb on tb.message_id = mb.message_id
      where mb.issuer_id = b.issuer_id
        and mb.published_at <= b.published_at
        and mb.published_at >= b.published_at - interval '30 days'
        and tb.id <> b.trade_id
        and tb.is_open_market
        and tb.trade_type in ('buy', 'sell')
        and tb.confidence in ('high', 'medium')
      union all
      -- denne handelen selv (telles alltid som én innsider, også uten navn)
      select coalesce(b.ikey, 'self:' || b.trade_id::text), b.trade_type
      where b.is_ordinary
    ) x
  ) c
),
pts as (
  select
    cl.*,
    (cl.role_class is not null and cl.role_class <> 'unknown')              as role_known,
    case when cl.role_class in ('ceo', 'cfo') then 25 else 0 end            as role_pts,
    (cl.total_amount_nok is not null)                                       as size_known,
    case when cl.total_amount_nok > 1000000 then 20 else 0 end              as size_pts,
    (cl.holdings_after is not null and cl.quantity is not null
       and cl.quantity > 0 and cl.holdings_after - cl.quantity > 0)         as hold_known,
    case when cl.holdings_after is not null and cl.quantity is not null
           and cl.quantity > 0 and cl.holdings_after - cl.quantity > 0
           and cl.quantity / (cl.holdings_after - cl.quantity) > 0.25
         then 15 else 0 end                                                 as hold_pts,
    (cl.ikey is not null)                                                   as cluster_known,
    case when cl.ikey is not null and cl.buyers >= 2 then 25 else 0 end     as cluster_pts,
    case when cl.sellers > 0 then -25 else 0 end                            as sell_pts
  from cl
)
select
  p.trade_id::bigint                   as trade_id,
  p.message_id::int                    as message_id,
  p.issuer_id::int                     as issuer_id,
  p.issuer_sign,
  p.issuer_name,
  p.insider_name,
  p.insider_role,
  p.role_class,
  p.related_entity,
  p.is_closely_associated,
  p.trade_type,
  p.is_open_market,
  p.quantity,
  p.price,
  p.currency,
  p.total_amount,
  p.total_amount_nok,
  p.trade_date,
  p.published_at,
  p.url,
  p.confidence,
  p.source,
  case when p.is_scored then
    least(100, greatest(0, p.role_pts + p.size_pts + p.hold_pts + p.cluster_pts + 15 + p.sell_pts))::int
  end                                  as score,
  case when p.is_scored then jsonb_build_array(
    jsonb_build_object('key', 'role',     'label', 'Toppleder (daglig leder/økonomisjef)',    'points', p.role_pts,    'known', p.role_known),
    jsonb_build_object('key', 'size',     'label', 'Beløp over 1 MNOK',                       'points', p.size_pts,    'known', p.size_known),
    jsonb_build_object('key', 'holdings', 'label', 'Beholdningen øker mer enn 25 %',          'points', p.hold_pts,    'known', p.hold_known),
    jsonb_build_object('key', 'cluster',  'label', 'Minst to innsidere har kjøpt siste 30 dager', 'points', p.cluster_pts, 'known', p.cluster_known),
    jsonb_build_object('key', 'market',   'label', 'Bekreftet ordinært markedskjøp',          'points', 15,            'known', true),
    jsonb_build_object('key', 'sells',    'label', 'Innsidesalg i samme selskap siste 30 dager', 'points', p.sell_pts,  'known', true)
  ) else '[]'::jsonb end               as score_breakdown,
  p.qualifies                          as qualifies,
  p.buyers::int                        as cluster_buyers_30d,
  p.sellers::int                       as sells_30d
from pts p;

grant select on public.trade_signals to authenticated;

-- ---------------------------------------------------------------------------
-- 2. trade_performance: én rad per qualifying kjøp med kursdekning
--    entry = første kursdag STRENGT etter publiseringsdato (Europe/Oslo-dato), open hvis finnes.
--    ret_Nd = close N kursdager (rader i prices) etter entry_date / entry_price - 1.
--    n_days = antall kursdager etter entry_date (entry_date selv er dag 0); ret_Nd er NULL til n_days >= N.
-- ---------------------------------------------------------------------------
create or replace view public.trade_performance with (security_invoker = true) as
with q as (
  select
    t.id as trade_id,
    coalesce(m.issuer_id, t.issuer_id) as issuer_id,
    (m.published_at at time zone 'Europe/Oslo')::date as pub_date
  from public.insider_trades t
  join public.insider_messages m on m.message_id = t.message_id
  where t.is_open_market and t.trade_type = 'buy' and t.confidence in ('high', 'medium')
    and coalesce(m.issuer_id, t.issuer_id) is not null
)
select
  q.trade_id::bigint        as trade_id,
  q.issuer_id::int          as issuer_id,
  e.trade_date              as entry_date,
  e.price                   as entry_price,
  l.trade_date              as last_date,
  l.close                   as last_price,
  l.close / e.price - 1     as ret_to_date,
  n5.close  / e.price - 1   as ret_5d,
  n20.close / e.price - 1   as ret_20d,
  n60.close / e.price - 1   as ret_60d,
  n.cnt::int                as n_days
from q
cross join lateral (
  select p.trade_date, coalesce(nullif(p.open, 0), p.close) as price
  from public.prices p
  where p.issuer_id = q.issuer_id and p.trade_date > q.pub_date
  order by p.trade_date
  limit 1
) e
cross join lateral (
  select p.trade_date, p.close
  from public.prices p
  where p.issuer_id = q.issuer_id
  order by p.trade_date desc
  limit 1
) l
cross join lateral (
  select count(*) as cnt from public.prices p
  where p.issuer_id = q.issuer_id and p.trade_date > e.trade_date
) n
left join lateral (
  select p.close from public.prices p
  where p.issuer_id = q.issuer_id and p.trade_date >= e.trade_date
  order by p.trade_date offset 5 limit 1
) n5 on true
left join lateral (
  select p.close from public.prices p
  where p.issuer_id = q.issuer_id and p.trade_date >= e.trade_date
  order by p.trade_date offset 20 limit 1
) n20 on true
left join lateral (
  select p.close from public.prices p
  where p.issuer_id = q.issuer_id and p.trade_date >= e.trade_date
  order by p.trade_date offset 60 limit 1
) n60 on true
where e.price > 0;

grant select on public.trade_performance to authenticated;

-- ---------------------------------------------------------------------------
-- 3. issuer_signal_summary: én rad per issuer med minst én handel siste 365 dager
--    (vindu på coalesce(trade_date, publiseringsdato)). 30/90/180-dagersvinduer er relative til now()
--    og bruker published_at. «Kjøp» = qualifies, «salg» = ordinært salg (high/medium).
--    buyers_30d/sells_30d = ulike innsidere (lower(btrim(insider_name)); handler uten navn teller én per melding).
--    ret_since_last_buy = ret_to_date fra trade_performance for siste qualifying kjøp (NULL uten kurs).
--    buy_value_90d_nok: 0 hvis ingen qualifying kjøp siste 90 dager, NULL hvis kjøp finnes men ingen har NOK-beløp.
-- ---------------------------------------------------------------------------
create or replace view public.issuer_signal_summary with (security_invoker = true) as
with s as (
  select
    ts.*,
    coalesce(ts.trade_date, (ts.published_at at time zone 'Europe/Oslo')::date) as eff_date,
    coalesce(nullif(lower(btrim(ts.insider_name)), ''), 'msg:' || ts.message_id::text) as ikey   -- uten navn: én innsider per melding
  from public.trade_signals ts
  where ts.issuer_id is not null
),
agg as (
  select
    s.issuer_id,
    max(s.issuer_sign) as fallback_sign,
    max(s.issuer_name) as fallback_name,
    max(s.score) filter (where s.qualifies and s.published_at >= now() - interval '180 days') as max_score_180d,
    max(s.eff_date) filter (where s.qualifies) as last_buy_date,
    (array_agg(s.trade_id order by s.eff_date desc, s.published_at desc, s.trade_id desc)
       filter (where s.qualifies))[1] as last_buy_trade_id,
    count(distinct s.ikey) filter (where s.qualifies and s.published_at >= now() - interval '30 days')::int as buyers_30d,
    count(distinct s.ikey) filter (where s.is_open_market and s.trade_type = 'sell'
                                     and s.confidence in ('high', 'medium')
                                     and s.published_at >= now() - interval '30 days')::int as sells_30d,
    case
      when count(*) filter (where s.qualifies and s.published_at >= now() - interval '90 days') = 0 then 0
      else sum(s.total_amount_nok) filter (where s.qualifies and s.published_at >= now() - interval '90 days')
    end as buy_value_90d_nok
  from s
  group by s.issuer_id
  having bool_or(s.eff_date >= current_date - 365)
)
select
  a.issuer_id::int      as issuer_id,
  coalesce(i.sign, a.fallback_sign) as sign,
  coalesce(i.name, a.fallback_name) as name,
  a.max_score_180d::int as max_score_180d,
  a.last_buy_date,
  a.buyers_30d,
  a.sells_30d,
  a.buy_value_90d_nok,
  lp.close              as last_close,
  lp.trade_date         as last_close_date,
  tp.ret_to_date        as ret_since_last_buy
from agg a
left join public.issuers i on i.issuer_id = a.issuer_id
left join lateral (
  select p.close, p.trade_date from public.prices p
  where p.issuer_id = a.issuer_id order by p.trade_date desc limit 1
) lp on true
left join public.trade_performance tp on tp.trade_id = a.last_buy_trade_id;

grant select on public.issuer_signal_summary to authenticated;
