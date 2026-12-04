-- Ytelsestest: 20 000 handler / 150 selskaper / 30 000 kurs-rader. Rulles tilbake til slutt.
\set ON_ERROR_STOP on
\timing on
begin;
insert into public.issuers (issuer_id, sign, name) select 1000 + g, 'P' || g, 'Perf ' || g from generate_series(1, 150) g;
insert into public.insider_messages (message_id, issuer_id, issuer_sign, issuer_name, title, published_at)
select 100000 + g, 1000 + 1 + (g % 150), 'P', 'Perf', 'x', '2025-01-01'::timestamptz + (g * interval '25 minutes')
from generate_series(1, 20000) g;
insert into public.insider_trades (message_id, issuer_id, insider_name, role_class, trade_type, is_open_market, currency, price, quantity,
   total_amount, holdings_after, trade_date, source, confidence, parser_version)
select 100000 + g, 1000 + 1 + (g % 150), 'Innsider ' || (g % 700), (array['ceo','cfo','board','other'])[1 + g % 4],
   case when g % 5 = 0 then 'sell' else 'buy' end, true, 'NOK', 50, 1000 + g % 3000, 50000 + (g % 40) * 50000, 10000 + g % 9000,
   ('2025-01-01'::date + (g * 25 / 1440)), 'form', 'high', 'perf'
from generate_series(1, 20000) g;
insert into public.prices (issuer_id, trade_date, open, close)
select 1000 + i, d::date, 100, 101 from generate_series(1, 150) i, generate_series('2025-01-01'::date, '2025-07-19'::date, interval '1 day') d
where extract(isodow from d) < 6;
analyze public.insider_trades; analyze public.insider_messages; analyze public.prices;

\echo '--- count(*) trade_signals (alle 20 000 rader)'
select count(*), count(score), max(score), max(cluster_buyers_30d) from public.trade_signals;
\echo '--- feed-spørring: siste 50 qualifying, sortert på publisert'
select count(*) from (select * from public.trade_signals where qualifies order by published_at desc limit 50) x;
\echo '--- trade_performance'
select count(*), round(avg(ret_20d), 4) from public.trade_performance;
\echo '--- issuer_signal_summary'
select count(*), max(max_score_180d) from public.issuer_signal_summary;
\echo '--- EXPLAIN ANALYZE count(*) trade_signals (utdrag)'
explain (analyze, costs off, timing off, summary on) select count(*) from public.trade_signals;
rollback;
