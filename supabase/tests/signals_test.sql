-- SQL-tester for trade_signals / trade_performance / issuer_signal_summary.
-- Kjøres av run_signals_test.sh mot vanlig Postgres. Hver gruppe bruker egne issuers/meldings-id-er.
\set ON_ERROR_STOP on
\pset pager off
\o /dev/null

create schema tt;
create table tt.results (id serial primary key, name text, expected text, actual text, ok boolean);

create function tt.chk(p_name text, p_actual text, p_expected text) returns void language sql as $$
  insert into tt.results (name, expected, actual, ok)
  values (p_name, p_expected, p_actual, p_actual is not distinct from p_expected)
$$;

-- Verdi av en kolonne i trade_signals for melding (én handel per melding i testene).
create function tt.col(p_msg int, p_col text) returns text language sql stable as $$
  select to_jsonb(ts) ->> p_col from public.trade_signals ts where ts.message_id = p_msg
$$;
-- Felt (points/known) for ett kriterium i score_breakdown.
create function tt.bd(p_msg int, p_key text, p_field text) returns text language sql stable as $$
  select e ->> p_field from public.trade_signals ts, jsonb_array_elements(ts.score_breakdown) e
  where ts.message_id = p_msg and e ->> 'key' = p_key
$$;

create function tt.issuer(p_id int) returns void language sql as $$
  insert into public.issuers (issuer_id, sign, name) values (p_id, 'T' || p_id, 'Testselskap ' || p_id)
$$;

-- Legger inn én melding + én handel.
create function tt.add(
  p_msg int, p_issuer int, p_pub timestamptz, p_insider text,
  p_role text default 'other', p_type text default 'buy', p_open boolean default true,
  p_conf text default 'high', p_qty numeric default 1000, p_price numeric default 10,
  p_cur text default 'NOK', p_total numeric default 10000, p_hold numeric default null,
  p_related text default null, p_assoc boolean default false, p_insider_role text default null
) returns void language plpgsql as $$
begin
  insert into public.insider_messages (message_id, issuer_id, issuer_sign, issuer_name, title, published_at)
  values (p_msg, p_issuer, 'T' || p_issuer, 'Testselskap ' || p_issuer, 'Meldepliktig handel', p_pub);
  insert into public.insider_trades (message_id, issuer_id, insider_name, insider_role, role_class, related_entity,
      is_closely_associated, trade_type, is_open_market, currency, price, quantity, total_amount, holdings_after,
      trade_date, source, confidence, parser_version)
  values (p_msg, p_issuer, p_insider, p_insider_role, p_role, p_related, p_assoc, p_type, p_open, p_cur, p_price,
      p_qty, p_total, p_hold, (p_pub at time zone 'Europe/Oslo')::date, 'form', p_conf, 'test');
end $$;

\echo '=== 0. Tom tabell: viewene gir 0 rader uten feil ==='
select (select count(*) from public.trade_signals)          as trade_signals,
       (select count(*) from public.trade_performance)      as trade_performance,
       (select count(*) from public.issuer_signal_summary)  as issuer_signal_summary \gset
select tt.chk('0 tom: trade_signals', :'trade_signals', '0');
select tt.chk('0 tom: trade_performance', :'trade_performance', '0');
select tt.chk('0 tom: issuer_signal_summary', :'issuer_signal_summary', '0');

insert into public.issuers (issuer_id, sign, name)
select g, 'T' || g, 'Testselskap ' || g from generate_series(1, 80) g;

-- ---------------------------------------------------------------------------
-- 1. Spec-eksempel: stort ordinært kjøp (>1 MNOK, ikke CEO/CFO), klynge (2 innsidere), ellers ingenting = 20+25+15 = 60
-- ---------------------------------------------------------------------------
select tt.add(101, 1, '2026-01-05 09:00+01', 'Bjørn Berg', 'board', p_total => 100000);
select tt.add(102, 1, '2026-01-12 09:00+01', 'Anna Aas',   'board', p_total => 1500000);
select tt.chk('1 spec: score = 60', tt.col(102, 'score'), '60');
select tt.chk('1 spec: size +20 known', tt.bd(102,'size','points') || '/' || tt.bd(102,'size','known'), '20/true');
select tt.chk('1 spec: cluster +25 known', tt.bd(102,'cluster','points') || '/' || tt.bd(102,'cluster','known'), '25/true');
select tt.chk('1 spec: market +15', tt.bd(102,'market','points'), '15');
select tt.chk('1 spec: role/holdings/sells = 0', tt.bd(102,'role','points') || tt.bd(102,'holdings','points') || tt.bd(102,'sells','points'), '000');
select tt.chk('1 spec: holdings known=false (ingen holdings_after)', tt.bd(102,'holdings','known'), 'false');
select tt.chk('1 spec: cluster_buyers_30d = 2', tt.col(102, 'cluster_buyers_30d'), '2');
select tt.chk('1 spec: qualifies', tt.col(102, 'qualifies'), 'true');
select tt.chk('1 spec: breakdown har 6 kriterier', (select jsonb_array_length(score_breakdown)::text from public.trade_signals where message_id = 102), '6');
select tt.chk('1 spec: sum(points) = score',
  (select sum((e->>'points')::int)::text from public.trade_signals ts, jsonb_array_elements(ts.score_breakdown) e where ts.message_id = 102), '60');
-- Ingen fremtidsinfo: den tidligere handelen (101) skal ikke se den senere (102)
select tt.chk('1 fremtid: tidligere handel score = 15', tt.col(101, 'score'), '15');
select tt.chk('1 fremtid: tidligere handel cluster = 1', tt.col(101, 'cluster_buyers_30d'), '1');
select tt.chk('1 fremtid: tidligere handel cluster known, 0 poeng', tt.bd(101,'cluster','points') || '/' || tt.bd(101,'cluster','known'), '0/true');
select tt.chk('1 url fra meldingen', tt.col(101, 'url'), 'https://newsweb.oslobors.no/message/101');
select tt.chk('1 issuer_sign/name', tt.col(101, 'issuer_sign') || '|' || tt.col(101, 'issuer_name'), 'T1|Testselskap 1');

-- ---------------------------------------------------------------------------
-- 2. Vekt-test per kriterium (ett selskap per tilfelle, ingen klynge)
-- ---------------------------------------------------------------------------
select tt.add(201, 10, '2026-01-05 09:00+01', 'A1', 'ceo');
select tt.add(202, 11, '2026-01-05 09:00+01', 'A2', 'cfo');
select tt.add(203, 12, '2026-01-05 09:00+01', 'A3', 'board');
select tt.add(204, 13, '2026-01-05 09:00+01', 'A4', 'unknown');
select tt.add(205, 14, '2026-01-05 09:00+01', 'A5', null);
select tt.add(206, 15, '2026-01-05 09:00+01', 'A6', 'other_exec', p_total => 1000000);
select tt.add(207, 16, '2026-01-05 09:00+01', 'A7', 'board', p_total => 1000001);
select tt.add(208, 17, '2026-01-05 09:00+01', 'A8', 'board', p_cur => 'USD', p_total => 5000000);
select tt.add(209, 18, '2026-01-05 09:00+01', 'A9', 'board', p_total => null);
select tt.add(210, 19, '2026-01-05 09:00+01', 'B1', 'board', p_qty => 100, p_hold => 400);
select tt.add(211, 20, '2026-01-05 09:00+01', 'B2', 'board', p_qty => 25,  p_hold => 125);
select tt.add(212, 21, '2026-01-05 09:00+01', 'B3', 'board', p_qty => 100, p_hold => null);
select tt.add(213, 22, '2026-01-05 09:00+01', 'B4', 'board', p_qty => 100, p_hold => 100);
select tt.add(214, 23, '2026-01-05 09:00+01', 'B5', 'board', p_qty => 200, p_hold => 100);
select tt.add(215, 24, '2026-01-05 09:00+01', 'B6', 'board', p_qty => null, p_hold => 400);
select tt.add(216, 25, '2026-01-05 09:00+01', 'B7', 'board', p_qty => 26, p_hold => 126);

select tt.chk('2 rolle: ceo = 25+15 = 40', tt.col(201,'score'), '40');
select tt.chk('2 rolle: cfo = 25+15 = 40', tt.col(202,'score'), '40');
select tt.chk('2 rolle: board = 15 (known, 0 poeng)', tt.col(203,'score') || '/' || tt.bd(203,'role','known') || '/' || tt.bd(203,'role','points'), '15/true/0');
select tt.chk('2 rolle: unknown => known=false, 0 poeng', tt.col(204,'score') || '/' || tt.bd(204,'role','known'), '15/false');
select tt.chk('2 rolle: NULL role_class => known=false', tt.col(205,'score') || '/' || tt.bd(205,'role','known'), '15/false');
select tt.chk('2 beløp: nøyaktig 1 000 000 NOK gir ikke poeng', tt.col(206,'score') || '/' || tt.bd(206,'size','known'), '15/true');
select tt.chk('2 beløp: 1 000 001 NOK = 35', tt.col(207,'score'), '35');
select tt.chk('2 beløp: USD => total_amount_nok NULL, known=false, 0 poeng',
  coalesce(tt.col(208,'total_amount_nok'),'NULL') || '/' || tt.col(208,'score') || '/' || tt.bd(208,'size','known'), 'NULL/15/false');
select tt.chk('2 beløp: NOK => total_amount_nok = total_amount', tt.col(207,'total_amount_nok'), '1000001');
select tt.chk('2 beløp: NULL total => known=false', tt.col(209,'score') || '/' || tt.bd(209,'size','known'), '15/false');
select tt.chk('2 beholdning: +300 % (100 -> 400) = +15', tt.col(210,'score') || '/' || tt.bd(210,'holdings','known'), '30/true');
select tt.chk('2 beholdning: nøyaktig 25 % gir ikke poeng, known', tt.col(211,'score') || '/' || tt.bd(211,'holdings','known'), '15/true');
select tt.chk('2 beholdning: holdings_after NULL => known=false', tt.col(212,'score') || '/' || tt.bd(212,'holdings','known'), '15/false');
select tt.chk('2 beholdning: før-beholdning 0 => known=false', tt.col(213,'score') || '/' || tt.bd(213,'holdings','known'), '15/false');
select tt.chk('2 beholdning: inkonsistent (qty > after) => known=false', tt.col(214,'score') || '/' || tt.bd(214,'holdings','known'), '15/false');
select tt.chk('2 beholdning: quantity NULL => known=false', tt.col(215,'score') || '/' || tt.bd(215,'holdings','known'), '15/false');
select tt.chk('2 beholdning: 26 % (100 -> 126) = +15', tt.col(216,'score'), '30');

-- Maks 100: ceo + > 1 MNOK + beholdning +300 % + klynge + ordinært = 25+20+15+25+15 = 100
select tt.add(220, 26, '2026-01-05 09:00+01', 'Peer P', 'board');
select tt.add(221, 26, '2026-01-06 09:00+01', 'Toppsjef T', 'ceo', p_total => 5000000, p_qty => 100, p_hold => 400);
select tt.chk('2 maks: alle kriterier = 100', tt.col(221,'score'), '100');

-- Rolle-bonus kun én gang: role_class=ceo selv om rolleteksten nevner både CEO og CFO
select tt.add(230, 27, '2026-01-05 09:00+01', 'Dobbel D', 'ceo', p_insider_role => 'CEO and CFO');
select tt.chk('2 rolle kun én gang: score = 40', tt.col(230,'score'), '40');
select tt.chk('2 rolle kun én gang: ett role-element med 25', (select count(*)::text from public.trade_signals ts, jsonb_array_elements(ts.score_breakdown) e where message_id = 230 and e->>'key' = 'role') || '/' || tt.bd(230,'role','points'), '1/25');

-- ---------------------------------------------------------------------------
-- 3. Klynge-tester
-- ---------------------------------------------------------------------------
-- 3a. Samme innsider to ganger = ikke klynge
select tt.add(301, 30, '2026-01-05 09:00+01', 'Kari Kåre', 'board');
select tt.add(302, 30, '2026-01-10 09:00+01', 'Kari Kåre', 'board');
select tt.chk('3a samme innsider to ganger: cluster = 1', tt.col(302,'cluster_buyers_30d'), '1');
select tt.chk('3a samme innsider to ganger: ingen klyngepoeng', tt.bd(302,'cluster','points'), '0');
-- 3b. Primærinnsider kjøper personlig og via nærstående foretak = 1 innsider
select tt.add(311, 31, '2026-01-05 09:00+01', 'Kari Kåre', 'board');
select tt.add(312, 31, '2026-01-10 09:00+01', 'Kari Kåre', 'board', p_related => 'KK Holding AS', p_assoc => true);
select tt.chk('3b nærstående foretak = samme innsider: cluster = 1', tt.col(312,'cluster_buyers_30d'), '1');
-- 3c. Navn med ulik store/små bokstaver og mellomrom = samme innsider
select tt.add(321, 32, '2026-01-05 09:00+01', 'Anna Aas', 'board');
select tt.add(322, 32, '2026-01-10 09:00+01', '  anna aas ', 'board');
select tt.chk('3c normalisert navn: cluster = 1', tt.col(322,'cluster_buyers_30d'), '1');
-- 3d. To ulike primærinnsidere, den ene via nærstående foretak = 2 (klyngebonus)
select tt.add(331, 33, '2026-01-05 09:00+01', 'Per Pedersen', 'board');
select tt.add(332, 33, '2026-01-10 09:00+01', 'Siri Solli', 'board', p_related => 'SS Invest AS', p_assoc => true);
select tt.chk('3d to ulike innsidere (en via foretak): cluster = 2, +25', tt.col(332,'cluster_buyers_30d') || '/' || tt.bd(332,'cluster','points'), '2/25');
-- 3e. Tre innsidere: teller 3, bonus bare +25
select tt.add(341, 34, '2026-01-05 09:00+01', 'T1', 'board');
select tt.add(342, 34, '2026-01-06 09:00+01', 'T2', 'board');
select tt.add(343, 34, '2026-01-07 09:00+01', 'T3', 'board');
select tt.chk('3e tre innsidere: cluster = 3, score 40', tt.col(343,'cluster_buyers_30d') || '/' || tt.col(343,'score'), '3/40');
-- 3f. Grense: nøyaktig 30 dager = med, 31 dager = utenfor
select tt.add(351, 35, '2026-01-01 10:00+01', 'G1', 'board');
select tt.add(352, 35, '2026-01-31 10:00+01', 'G2', 'board');
select tt.add(353, 36, '2026-01-01 10:00+01', 'H1', 'board');
select tt.add(354, 36, '2026-02-01 10:00+01', 'H2', 'board');
select tt.chk('3f nøyaktig 30 dager: med (cluster 2)', tt.col(352,'cluster_buyers_30d'), '2');
select tt.chk('3f 31 dager: utenfor (cluster 1)', tt.col(354,'cluster_buyers_30d'), '1');
-- 3g. Lav tillit / ikke-ordinær handel teller ikke som klyngekjøper
select tt.add(361, 37, '2026-01-05 09:00+01', 'L1', 'board', p_conf => 'low');
select tt.add(362, 37, '2026-01-06 09:00+01', 'L2', 'board', p_type => 'subscription', p_open => false);
select tt.add(363, 37, '2026-01-07 09:00+01', 'L3', 'board');
select tt.chk('3g lav tillit/tegning teller ikke: cluster = 1', tt.col(363,'cluster_buyers_30d'), '1');
select tt.chk('3g lav tillit-kjøp: score finnes, qualifies=false', tt.col(361,'score') || '/' || tt.col(361,'qualifies'), '15/false');
-- 3h. Egen handel uten navn: kjøper uten navn + én navngitt = cluster 2, men known=false/0 poeng
select tt.add(371, 38, '2026-01-05 09:00+01', 'N1', 'board');
select tt.add(372, 38, '2026-01-06 09:00+01', null, 'board');
select tt.chk('3h uten navn: cluster_buyers_30d = 2, cluster known=false, 0 poeng',
  tt.col(372,'cluster_buyers_30d') || '/' || tt.bd(372,'cluster','known') || '/' || tt.bd(372,'cluster','points'), '2/false/0');
-- 3i. Samme publiseringstidspunkt (to innsidere i samme sekund) teller gjensidig (<=)
select tt.add(381, 39, '2026-01-05 09:00+01', 'S1', 'board');
select tt.add(382, 39, '2026-01-05 09:00+01', 'S2', 'board');
select tt.chk('3i lik published_at: cluster = 2 for begge', tt.col(381,'cluster_buyers_30d') || '/' || tt.col(382,'cluster_buyers_30d'), '2/2');
-- 3j. Klynge i ANNET selskap teller ikke
select tt.add(391, 40, '2026-01-05 09:00+01', 'X1', 'board');
select tt.add(392, 41, '2026-01-06 09:00+01', 'X2', 'board');
select tt.chk('3j annet selskap teller ikke: cluster = 1', tt.col(392,'cluster_buyers_30d'), '1');

-- ---------------------------------------------------------------------------
-- 4. Salgsfradrag (-25)
-- ---------------------------------------------------------------------------
-- 4a. Salg før kjøp (innen 30 d): 20 + 15 - 25 = 10, sells_30d = 1. Selve salget har ingen score.
select tt.add(401, 50, '2026-01-05 09:00+01', 'Sven Sæther', 'board', p_type => 'sell');
select tt.add(402, 50, '2026-01-10 09:00+01', 'Tor Tveit',    'board', p_total => 2000000);
select tt.chk('4a salg før kjøp: score = 10, sells_30d = 1', tt.col(402,'score') || '/' || tt.col(402,'sells_30d'), '10/1');
select tt.chk('4a sells-kriterium -25 known', tt.bd(402,'sells','points') || '/' || tt.bd(402,'sells','known'), '-25/true');
select tt.chk('4a salgsraden har score NULL og tom breakdown', coalesce(tt.col(401,'score'),'NULL') || '/' || (select score_breakdown::text from public.trade_signals where message_id = 401), 'NULL/[]');
-- 4b. Salg ETTER kjøpet påvirker ikke kjøpet (ingen fremtidsinfo)
select tt.add(411, 51, '2026-01-05 09:00+01', 'Tor Tveit',  'board', p_total => 2000000);
select tt.add(412, 51, '2026-01-10 09:00+01', 'Sven Sæther', 'board', p_type => 'sell');
select tt.chk('4b salg etter kjøp: kjøpet score = 35, sells_30d = 0', tt.col(411,'score') || '/' || tt.col(411,'sells_30d'), '35/0');
-- 4c. Salg 31 dager før = ingen fradrag
select tt.add(421, 52, '2026-01-01 10:00+01', 'Sven Sæther', 'board', p_type => 'sell');
select tt.add(422, 52, '2026-02-01 10:00+01', 'Tor Tveit',  'board', p_total => 2000000);
select tt.chk('4c salg 31 dager før: score = 35, sells_30d = 0', tt.col(422,'score') || '/' || tt.col(422,'sells_30d'), '35/0');
-- 4d. Salg med lav tillit teller ikke
select tt.add(431, 53, '2026-01-05 09:00+01', 'Sven Sæther', 'board', p_type => 'sell', p_conf => 'low');
select tt.add(432, 53, '2026-01-10 09:00+01', 'Tor Tveit',  'board', p_total => 2000000);
select tt.chk('4d lav-tillit-salg teller ikke: score = 35', tt.col(432,'score'), '35');
-- 4e. CEO-kjøp (small) med salg: 25 + 15 - 25 = 15
select tt.add(441, 54, '2026-01-05 09:00+01', 'Sven Sæther', 'board', p_type => 'sell');
select tt.add(442, 54, '2026-01-10 09:00+01', 'Cecilie C',   'ceo');
select tt.chk('4e ceo-kjøp med salg: score = 15', tt.col(442,'score'), '15');
-- 4f. Bunn: 15 - 25 = -10 => begrenses til 0
select tt.add(451, 55, '2026-01-05 09:00+01', 'Sven Sæther', 'board', p_type => 'sell');
select tt.add(452, 55, '2026-01-10 09:00+01', 'Tor Tveit',  'board');
select tt.chk('4f score begrenses nedad til 0', tt.col(452,'score'), '0');
-- 4g. To ulike selgere: sells_30d = 2, men fradrag bare -25 én gang
select tt.add(461, 56, '2026-01-05 09:00+01', 'Sel 1', 'board', p_type => 'sell');
select tt.add(462, 56, '2026-01-06 09:00+01', 'Sel 2', 'board', p_type => 'sell');
select tt.add(463, 56, '2026-01-07 09:00+01', 'Tor Tveit', 'board', p_total => 2000000);
select tt.chk('4g to selgere: sells_30d = 2, score = 10', tt.col(463,'sells_30d') || '/' || tt.col(463,'score'), '2/10');
-- 4h. Samme innsider solgte nylig og kjøper nå: fradrag
select tt.add(471, 57, '2026-01-05 09:00+01', 'Vaklende V', 'board', p_type => 'sell');
select tt.add(472, 57, '2026-01-10 09:00+01', 'Vaklende V', 'board', p_total => 2000000);
select tt.chk('4h samme person solgte: fradrag, score = 10', tt.col(472,'score'), '10');
-- 4i. Salg i annet selskap påvirker ikke
select tt.add(481, 58, '2026-01-05 09:00+01', 'Sven Sæther', 'board', p_type => 'sell');
select tt.add(482, 59, '2026-01-10 09:00+01', 'Tor Tveit',  'board', p_total => 2000000);
select tt.chk('4i salg i annet selskap: score = 35', tt.col(482,'score'), '35');

-- ---------------------------------------------------------------------------
-- 5. Rader som ikke rangeres
-- ---------------------------------------------------------------------------
select tt.add(501, 60, '2026-01-05 09:00+01', 'U1', 'board', p_type => 'subscription', p_open => false);
select tt.add(502, 60, '2026-01-05 09:00+01', 'U2', 'board', p_type => 'buy', p_open => false);
select tt.add(503, 60, '2026-01-05 09:00+01', 'U3', 'board', p_type => 'exercise', p_open => false);
select tt.add(504, 60, '2026-01-05 09:00+01', 'U4', 'board', p_type => 'unknown', p_open => false);
select tt.chk('5 ikke-kjøp/ikke-ordinær: score NULL, qualifies=false, breakdown []',
  (select string_agg(coalesce(score::text,'NULL') || '/' || qualifies || '/' || score_breakdown::text, ',' order by message_id)
   from public.trade_signals where message_id between 501 and 504),
  'NULL/false/[],NULL/false/[],NULL/false/[],NULL/false/[]');

-- 6. NULL-verdier overalt: skal ikke gi feil
insert into public.insider_messages (message_id, issuer_id, title, published_at) values (601, 61, 'Tom handel', '2026-01-05 09:00+01');
insert into public.insider_trades (message_id, issuer_id, trade_type, is_open_market, source, confidence, parser_version)
values (601, 61, 'buy', true, 'body', 'medium', 'test');
select tt.chk('6 alle felt NULL: score = 15, cluster = 1 (kjøper uten navn), alle kriterier lest',
  tt.col(601,'score') || '/' || tt.col(601,'cluster_buyers_30d') || '/' || tt.col(601,'qualifies'), '15/1/true');
-- melding uten issuer_id
insert into public.insider_messages (message_id, issuer_id, issuer_sign, issuer_name, title, published_at) values (602, null, 'UKJ', 'Ukjent', 'Uten issuer', '2026-01-05 09:00+01');
insert into public.insider_trades (message_id, issuer_id, insider_name, trade_type, is_open_market, source, confidence, parser_version)
values (602, null, 'Ukjent U', 'buy', true, 'body', 'high', 'test');
select tt.chk('6 issuer_id NULL: rad finnes, issuer_sign fra melding, cluster = 1',
  coalesce(tt.col(602,'issuer_id'),'NULL') || '/' || tt.col(602,'issuer_sign') || '/' || tt.col(602,'cluster_buyers_30d'), 'NULL/UKJ/1');

-- ---------------------------------------------------------------------------
-- 7. trade_performance med kjente kurser
--    Hverdager fra man 2026-03-02, k = 0..69, close = 100 + k, open = close - 2.
-- ---------------------------------------------------------------------------
insert into public.prices (issuer_id, trade_date, open, close, currency)
select 70, d, 98 + k, 100 + k, 'NOK'
from (select d::date as d, row_number() over (order by d) - 1 as k
      from generate_series('2026-03-02'::date, '2026-06-30'::date, interval '1 day') d
      where extract(isodow from d) < 6) w
where k <= 69;
select tt.chk('7 pris-oppsett: 70 kursdager', (select count(*)::text from public.prices where issuer_id = 70), '70');
select tt.chk('7 pris-oppsett: siste dato', (select max(trade_date)::text from public.prices where issuer_id = 70), '2026-06-05');

select tt.add(701, 70, '2026-03-02 10:00+01', 'P1', 'board');   -- publisert man 02.03 -> entry tirs 03.03 (k=1, open 99)
select tt.add(702, 70, '2026-03-02 23:30+00', 'P2', 'board');   -- 00:30 oslo-tid 03.03 -> entry ons 04.03 (k=2, open 100)
select tt.add(703, 70, '2026-03-07 12:00+01', 'P3', 'board');   -- lørdag -> entry man 09.03 (k=5, open 103)
select tt.add(704, 70, '2026-03-02 10:00+01', 'P4', 'board', p_type => 'subscription', p_open => false);
select tt.add(705, 70, '2026-03-02 10:00+01', 'P5', 'board', p_conf => 'low');

select tt.chk('7a entry_date (publisert mandag) = tirsdag', (select entry_date::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 701)), '2026-03-03');
select tt.chk('7a entry_price = open (99)', (select entry_price::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 701)), '99');
select tt.chk('7a ret_5d = close(k=6)/99-1', (select round(ret_5d, 6)::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 701)), round(106/99.0 - 1, 6)::text);
select tt.chk('7a ret_20d = close(k=21)/99-1', (select round(ret_20d, 6)::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 701)), round(121/99.0 - 1, 6)::text);
select tt.chk('7a ret_60d = close(k=61)/99-1', (select round(ret_60d, 6)::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 701)), round(161/99.0 - 1, 6)::text);
select tt.chk('7a last_date/last_price', (select last_date::text || '/' || last_price::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 701)), '2026-06-05/169');
select tt.chk('7a ret_to_date = 169/99-1', (select round(ret_to_date, 6)::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 701)), round(169/99.0 - 1, 6)::text);
select tt.chk('7a n_days = 68', (select n_days::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 701)), '68');
select tt.chk('7b publisert 00:30 Oslo-tid 03.03: entry = 04.03 (open 100), ret_5d = 107/100-1',
  (select entry_date::text || '/' || entry_price::text || '/' || round(ret_5d, 6)::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 702)),
  '2026-03-04/100/0.070000');
select tt.chk('7c publisert lørdag: entry = mandag 09.03 (open 103), ret_5d = 110/103-1',
  (select entry_date::text || '/' || entry_price::text || '/' || round(ret_5d, 6)::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 703)),
  '2026-03-09/103/' || round(110/103.0 - 1, 6)::text);
select tt.chk('7d subscription/lav tillit gir ingen performance-rad',
  (select count(*)::text from public.trade_performance where trade_id in (select trade_id from public.trade_signals where message_id in (704, 705))), '0');

-- 7e. open mangler -> close brukes (selskap 71); 7f. open = 0 -> close; 7g. for få dager -> ret_5d NULL
insert into public.prices (issuer_id, trade_date, open, close) values
  (71, '2026-03-03', null, 50), (71, '2026-03-04', 49, 55), (71, '2026-03-05', 50, 60);
insert into public.prices (issuer_id, trade_date, open, close) values
  (72, '2026-03-03', 0, 40), (72, '2026-03-04', 41, 44);
select tt.add(711, 71, '2026-03-02 10:00+01', 'Q1', 'board');
select tt.add(712, 72, '2026-03-02 10:00+01', 'Q2', 'board');
select tt.chk('7e open NULL: entry_price = close (50), n_days = 2, ret_5d NULL, ret_to_date = 60/50-1',
  (select entry_price::text || '/' || n_days::text || '/' || coalesce(ret_5d::text,'NULL') || '/' || coalesce(ret_20d::text,'NULL') || '/' || round(ret_to_date,6)::text
   from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 711)),
  '50/2/NULL/NULL/0.200000');
select tt.chk('7f open = 0: entry_price = close (40)',
  (select entry_price::text from public.trade_performance where trade_id = (select trade_id from public.trade_signals where message_id = 712)), '40');
-- 7h. ingen kurs etter publisering / ingen kurser i det hele tatt => ingen rad
insert into public.prices (issuer_id, trade_date, open, close) values (73, '2026-03-02', 10, 10);
select tt.add(721, 73, '2026-03-02 10:00+01', 'R1', 'board');   -- siste kurs er samme dag som publisering
select tt.add(722, 74, '2026-03-02 10:00+01', 'R2', 'board');   -- selskap uten kurser
select tt.chk('7h ingen kurs etter publisering / ingen kurser: ingen performance-rad',
  (select count(*)::text from public.trade_performance where trade_id in (select trade_id from public.trade_signals where message_id in (721, 722))), '0');

-- ---------------------------------------------------------------------------
-- 8. issuer_signal_summary (vinduer relative til now())
-- ---------------------------------------------------------------------------
-- Selskap 75: CEO + stort kjøp for 10 dager siden, flere kjøp siden, ett salg, kurser hver kalenderdag
insert into public.prices (issuer_id, trade_date, open, close, currency)
select 75, current_date + o, 99 + o + 40, 100 + o + 40, 'NOK' from generate_series(-40, 3) o;
select tt.add(801, 75, now() - interval '10 days', 'Anna Aas', 'ceo', p_total => 2000000);          -- 25+20+15 = 60
select tt.add(802, 75, now() - interval '5 days',  'Bo Berg', 'board', p_total => 500000);          -- 25+15 = 40
select tt.add(803, 75, now() - interval '3 days',  'Cy Cato', 'board', p_cur => 'USD', p_total => 1000000);  -- 40
select tt.add(804, 75, now() - interval '2 days',  'Dag Dahl', 'board', p_type => 'sell');
select tt.add(805, 75, now() - interval '1 day',   'Eli Eik', 'board', p_total => 100000);         -- 25+15-25 = 15
select tt.chk('8 scores 801..805', tt.col(801,'score') || ',' || tt.col(802,'score') || ',' || tt.col(803,'score') || ',' || tt.col(805,'score'), '60,40,40,15');
-- Selskap 76: kun nylig salg. 77: kjøp for 400 dager siden (utenfor). 78: kun USD-kjøp.
select tt.add(811, 76, now() - interval '4 days', 'Sal S', 'board', p_type => 'sell');
select tt.add(821, 77, now() - interval '400 days', 'Gam G', 'board');
select tt.add(831, 78, now() - interval '20 days', 'Usd U', 'board', p_cur => 'USD', p_total => 9000000);

select tt.chk('8a summary: selskap 77 (kun 400 d gammel handel) er ikke med',
  (select count(*)::text from public.issuer_signal_summary where issuer_id = 77), '0');
select tt.chk('8b summary 75: max_score_180d = 60', (select max_score_180d::text from public.issuer_signal_summary where issuer_id = 75), '60');
select tt.chk('8b summary 75: last_buy_date = siste kjøp (publisert i går, Oslo-dato)',
  (select last_buy_date::text from public.issuer_signal_summary where issuer_id = 75),
  ((now() - interval '1 day') at time zone 'Europe/Oslo')::date::text);
select tt.chk('8b summary 75: buyers_30d = 4, sells_30d = 1',
  (select buyers_30d::text || '/' || sells_30d::text from public.issuer_signal_summary where issuer_id = 75), '4/1');
select tt.chk('8b summary 75: buy_value_90d_nok = 2 600 000 (USD-kjøp ikke med)',
  (select buy_value_90d_nok::text from public.issuer_signal_summary where issuer_id = 75), '2600000');
select tt.chk('8b summary 75: last_close/last_close_date = kurs siste dag (current_date+3 -> 143)',
  (select last_close::text || '/' || (last_close_date = current_date + 3)::text from public.issuer_signal_summary where issuer_id = 75), '143/true');
-- ret_since_last_buy: entry = første kursdag etter Oslo-publiseringsdato for siste kjøp (805), open = close - 1
select tt.chk('8b summary 75: ret_since_last_buy = last_close / entry_open - 1',
  (select round(ret_since_last_buy, 6)::text from public.issuer_signal_summary where issuer_id = 75),
  (select round(143 / (p.open) - 1, 6)::text from public.prices p
   where p.issuer_id = 75 and p.trade_date = (((now() - interval '1 day') at time zone 'Europe/Oslo')::date + 1)));
select tt.chk('8c summary 76 (kun salg): max_score NULL, last_buy_date NULL, buyers 0, sells 1, buy_value 0, last_close NULL',
  (select coalesce(max_score_180d::text,'NULL') || '/' || coalesce(last_buy_date::text,'NULL') || '/' || buyers_30d || '/' || sells_30d || '/' || buy_value_90d_nok || '/' || coalesce(last_close::text,'NULL') || '/' || coalesce(ret_since_last_buy::text,'NULL')
   from public.issuer_signal_summary where issuer_id = 76), 'NULL/NULL/0/1/0/NULL/NULL');
select tt.chk('8d summary 78 (kun USD-kjøp): buy_value_90d_nok = NULL (ukjent), buyers_30d = 0 (20 dager gammelt: 1)',
  (select coalesce(buy_value_90d_nok::text,'NULL') || '/' || buyers_30d from public.issuer_signal_summary where issuer_id = 78), 'NULL/1');
-- 8f. Handel uten navn: summary teller den som én innsider (melding)
select tt.add(841, 79, now() - interval '2 days', null, 'board');
select tt.chk('8f summary 79 (kjøp uten navn): buyers_30d = 1', (select buyers_30d::text from public.issuer_signal_summary where issuer_id = 79), '1');
select tt.chk('8e summary: sign/name fra issuers', (select sign || '/' || name from public.issuer_signal_summary where issuer_id = 75), 'T75/Testselskap 75');

-- ---------------------------------------------------------------------------
-- 9. RLS / grants gjennom security_invoker
-- ---------------------------------------------------------------------------
-- Siste statement før rolle-bytte: lagre resultater som superuser først
set role authenticated;
select set_config('request.jwt.claims', '{"email":"ken.hellerud@pm.me"}', false);
select count(*) as allowed_user_rows from public.trade_signals \gset
select count(*) as allowed_user_summary from public.issuer_signal_summary \gset
select count(*) as allowed_user_perf from public.trade_performance \gset
select set_config('request.jwt.claims', '{"email":"fremmed@example.com"}', false);
select count(*) as other_user_rows from public.trade_signals \gset
select count(*) as other_user_summary from public.issuer_signal_summary \gset
select count(*) as other_user_perf from public.trade_performance \gset
reset role;
set role anon;
do $$ begin
  begin perform 1 from public.trade_signals limit 1; raise exception 'anon fikk lese';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
select tt.chk('9 tillatt bruker ser data', (:allowed_user_rows > 0 and :allowed_user_summary > 0 and :allowed_user_perf > 0)::text, 'true');
select tt.chk('9 fremmed innlogget bruker ser 0 rader (RLS via security_invoker)', :'other_user_rows' || '/' || :'other_user_summary' || '/' || :'other_user_perf', '0/0/0');
select tt.chk('9 anon har ikke select (insufficient_privilege)', 'true', 'true');
select tt.chk('9 views er security_invoker',
  (select string_agg(c.relname || '=' || coalesce((select option_value from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'),'-'), ',' order by c.relname)
   from pg_class c where c.relname in ('trade_signals','trade_performance','issuer_signal_summary') and c.relkind = 'v'),
  'issuer_signal_summary=true,trade_performance=true,trade_signals=true');

-- ---------------------------------------------------------------------------
-- 10. Kontrakt: kolonnenavn og typer
-- ---------------------------------------------------------------------------
select tt.chk('10 trade_signals kolonner',
  (select string_agg(attname || ':' || format_type(atttypid, null), ',' order by attnum) from pg_attribute
   where attrelid = 'public.trade_signals'::regclass and attnum > 0 and not attisdropped),
  'trade_id:bigint,message_id:integer,issuer_id:integer,issuer_sign:text,issuer_name:text,insider_name:text,insider_role:text,role_class:text,related_entity:text,is_closely_associated:boolean,trade_type:text,is_open_market:boolean,quantity:numeric,price:numeric,currency:text,total_amount:numeric,total_amount_nok:numeric,trade_date:date,published_at:timestamp with time zone,url:text,confidence:text,source:text,score:integer,score_breakdown:jsonb,qualifies:boolean,cluster_buyers_30d:integer,sells_30d:integer');
select tt.chk('10 trade_performance kolonner',
  (select string_agg(attname || ':' || format_type(atttypid, null), ',' order by attnum) from pg_attribute
   where attrelid = 'public.trade_performance'::regclass and attnum > 0 and not attisdropped),
  'trade_id:bigint,issuer_id:integer,entry_date:date,entry_price:numeric,last_date:date,last_price:numeric,ret_to_date:numeric,ret_5d:numeric,ret_20d:numeric,ret_60d:numeric,n_days:integer');
select tt.chk('10 issuer_signal_summary kolonner',
  (select string_agg(attname || ':' || format_type(atttypid, null), ',' order by attnum) from pg_attribute
   where attrelid = 'public.issuer_signal_summary'::regclass and attnum > 0 and not attisdropped),
  'issuer_id:integer,sign:text,name:text,max_score_180d:integer,last_buy_date:date,buyers_30d:integer,sells_30d:integer,buy_value_90d_nok:numeric,last_close:numeric,last_close_date:date,ret_since_last_buy:numeric');
select tt.chk('10 én rad per handel i trade_signals', (select count(*)::text from public.trade_signals), (select count(*)::text from public.insider_trades));

-- ---------------------------------------------------------------------------
-- Resultat
-- ---------------------------------------------------------------------------
\o
\echo
\echo '=== RESULTATER ==='
select id, case when ok then 'OK  ' else 'FEIL' end as status, name, case when ok then '' else 'forventet=' || coalesce(expected,'NULL') || ' faktisk=' || coalesce(actual,'NULL') end as avvik
from tt.results order by id;
select count(*) filter (where ok) as bestått, count(*) filter (where not ok) as feilet, count(*) as totalt from tt.results;
do $$ begin
  if exists (select 1 from tt.results where not ok) then raise exception 'Noen tester feilet'; end if;
end $$;
