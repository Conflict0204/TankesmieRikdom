import { useEffect, useMemo, useState } from "react";
import { api, daysAgoDate } from "./api";
import { DASH, fmtDate, fmtInt, fmtNok, fmtNum, fmtDateTime } from "./format";
import { href, useAsync, useDebounced, useWatch, type Route } from "./hooks";
import PriceChart from "./PriceChart";
import type { Issuer, IssuerSummary, PricePoint, PriceSymbol, TradeSignal } from "./types";

const EMPTY_TRADES: TradeSignal[] = [];
import {
  Disclaimer, Empty, ErrorBox, IssuerLink, Loading, Method, PerformanceTable, Ret, Stat, TradesTable, WatchStar, type PerfRow,
} from "./ui";

function IssuerSearch() {
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 250);
  const [hits, setHits] = useState<Issuer[]>([]);
  useEffect(() => {
    let cancel = false;
    if (dq.trim().length < 2) { setHits([]); return; }
    api.searchIssuers(dq).then((h) => { if (!cancel) setHits(h); }, () => { if (!cancel) setHits([]); });
    return () => { cancel = true; };
  }, [dq]);
  return (
    <div className="search-box">
      <label>Finn selskap
        <input type="search" placeholder="Ticker eller navn" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
      </label>
      {hits.length > 0 && (
        <ul className="hits" aria-label="Søkeresultater">
          {hits.map((h) => (
            <li key={h.issuer_id}><a href={href("analyse", h.issuer_id)}><strong>{h.sign ?? "?"}</strong> <span className="muted">{h.name}</span></a></li>
          ))}
        </ul>
      )}
      {dq.trim().length >= 2 && hits.length === 0 && <p className="muted small">Ingen selskaper funnet.</p>}
    </div>
  );
}

type RankSort = "score" | "buyers" | "value" | "ret";

function Ranking() {
  const { ids, watch } = useWatch();
  const { data, error, loading, reload } = useAsync(() => api.summaries(null), []);
  const [sort, setSort] = useState<RankSort>("score");
  const [onlyWatch, setOnlyWatch] = useState(false);
  const rows = useMemo(() => {
    const r = (data ?? []).filter((s) => !onlyWatch || watch.has(s.issuer_id));
    const num = (v: number | null) => v ?? -Infinity;
    const key: Record<RankSort, (s: IssuerSummary) => number> = {
      score: (s) => num(s.max_score_180d), buyers: (s) => num(s.buyers_30d), value: (s) => num(s.buy_value_90d_nok), ret: (s) => num(s.ret_since_last_buy),
    };
    return [...r].sort((a, b) => key[sort](b) - key[sort](a));
  }, [data, sort, onlyWatch, watch]);

  return (
    <section aria-labelledby="h-rank">
      <h2 id="h-rank">Rangering av selskaper</h2>
      <p className="muted small">Selskaper med minst én innsidehandel siste 365 dager. Velg et selskap for kursgraf og handelshistorikk.</p>
      <div className="filters">
        <label>Sorter etter
          <select value={sort} onChange={(e) => setSort(e.target.value as RankSort)}>
            <option value="score">Høyeste score (180 d)</option>
            <option value="buyers">Flest kjøpere (30 d)</option>
            <option value="value">Kjøpsverdi (90 d, NOK)</option>
            <option value="ret">Utvikling siden siste kjøp</option>
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={onlyWatch} onChange={(e) => setOnlyWatch(e.target.checked)} /> Kun mine aksjer ({ids.length})</label>
      </div>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data && <Loading what="rangering" />}
      {data && rows.length === 0 && <Empty title="Ingen selskaper å vise">{onlyWatch ? "Ingen av mine aksjer har innsidehandler siste 365 dager." : "issuer_signal_summary er tom: ingen handler er parset ennå."}</Empty>}
      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="resp">
            <caption className="sr-only">Selskaper rangert etter valgt kriterium</caption>
            <thead>
              <tr>
                <th scope="col">Selskap</th>
                <th scope="col" className="num">Høyeste score 180 d</th>
                <th scope="col" className="num">Kjøpere 30 d</th>
                <th scope="col" className="num">Salg 30 d</th>
                <th scope="col" className="num">Kjøpt 90 d (NOK)</th>
                <th scope="col">Siste kjøp</th>
                <th scope="col" className="num">Siste kurs</th>
                <th scope="col" className="num">Siden siste kjøp</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 100).map((s) => (
                <tr key={s.issuer_id}>
                  <td data-label="Selskap"><IssuerLink id={s.issuer_id} sign={s.sign} name={s.name} /> <WatchStar id={s.issuer_id} /></td>
                  <td data-label="Høyeste score 180 d" className="num">{fmtInt(s.max_score_180d)}</td>
                  <td data-label="Kjøpere 30 d" className="num">{fmtInt(s.buyers_30d)}</td>
                  <td data-label="Salg 30 d" className="num">{fmtInt(s.sells_30d)}</td>
                  <td data-label="Kjøpt 90 d (NOK)" className="num">{fmtNok(s.buy_value_90d_nok, true)}</td>
                  <td data-label="Siste kjøp">{fmtDate(s.last_buy_date)}</td>
                  <td data-label="Siste kurs" className="num">{s.last_close != null ? <>{fmtNum(s.last_close)}<span className="muted small d2">{fmtDate(s.last_close_date)}</span></> : <span className="muted" title="Ingen kursdata for dette selskapet">ingen kurs</span>}</td>
                  <td data-label="Siden siste kjøp" className="num"><Ret value={s.ret_since_last_buy} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 100 && <p className="muted small">Viser de 100 første av {rows.length}. Bruk søk for å finne andre.</p>}
        </div>
      )}
    </section>
  );
}

function WatchPerformance() {
  const { ids } = useWatch();
  const idKey = ids.join(",");
  const { data, error, loading, reload } = useAsync(async () => {
    if (ids.length === 0) return [] as PerfRow[];
    const [perf, trades] = await Promise.all([api.performanceFor(ids), api.watchTrades(ids, true)]);
    const byId = new Map(trades.map((t) => [t.trade_id, t]));
    return perf.map((p) => ({ perf: p, trade: byId.get(p.trade_id) }));
  }, [idKey]);

  return (
    <section aria-labelledby="h-wp">
      <h2 id="h-wp">Innsidekjøp og utvikling siden: mine aksjer</h2>
      <p className="muted small">Bekreftede ordinære innsidekjøp (siste 365 dager) i aksjene du følger, med avkastning fra entry-kurs etter publisering. Se «Metode og begrensninger» nedenfor.</p>
      {ids.length === 0 && <Empty title="Du følger ingen aksjer ennå">Legg til aksjer under «Mine aksjer» (eller med ☆), så dukker innsidekjøp og utvikling opp her.</Empty>}
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data && ids.length > 0 && <Loading what="utvikling" />}
      {data && ids.length > 0 && data.length === 0 && (
        <Empty title="Ingen kjøp med kursdekning">Mine aksjer har ingen qualifying innsidekjøp med kursdata ennå. Enten mangler kursdata, eller det har ikke vært kvalifiserte kjøp, eller første kurs etter publisering er ikke hentet.</Empty>
      )}
      {data && data.length > 0 && <PerformanceTable rows={data} showIssuer />}
    </section>
  );
}

function priceEmptyReason(sym: PriceSymbol | null): { title: string; text: string } {
  if (!sym) return { title: "Ingen kursdata for dette selskapet", text: "Det er ikke registrert noe kurssymbol (price_symbols) for selskapet, så kurser hentes ikke. Uten kurs kan vi ikke vise graf eller avkastning." };
  if (!sym.active) return { title: "Kurshenting er slått av", text: `Symbolet ${sym.symbol} er markert som inaktivt, så kurser hentes ikke.` };
  if (sym.last_error) return { title: "Kurshenting feilet for dette selskapet", text: `Symbolet ${sym.symbol} (${sym.source}) ga feil ved siste forsøk: ${sym.last_error}. Gratiskilden kan mangle dekning eller bruke et annet symbol.` };
  if (!sym.last_ok_at) return { title: "Kurser er ikke hentet ennå", text: `Symbolet ${sym.symbol} er registrert, men ingen vellykket kurshenting er logget ennå. Kurser hentes på hverdager etter børsslutt.` };
  return { title: "Ingen kursdager lagret", text: `Symbolet ${sym.symbol} ble sist hentet ${fmtDateTime(sym.last_ok_at)}, men ingen kursdager finnes i databasen for perioden.` };
}

function Company({ id }: { id: number }) {
  const sum = useAsync(async () => (await api.summaries([id]))[0] ?? null, [id]);
  const trades = useAsync(() => api.issuerTrades(id), [id]);
  const perf = useAsync(() => api.issuerPerformance(id), [id]);
  const prices = useAsync<{ rows: PricePoint[]; sym: PriceSymbol | null }>(async () => {
    const [rows, sym] = await Promise.all([api.issuerPrices(id, daysAgoDate(730)), api.priceSymbol(id)]);
    return { rows, sym };
  }, [id]);

  const t = trades.data ?? EMPTY_TRADES;
  const head = sum.data ?? (t[0] ? { sign: t[0].issuer_sign, name: t[0].issuer_name ?? "" } : null);
  const perfRows: PerfRow[] = useMemo(() => {
    const byId = new Map(t.map((x) => [x.trade_id, x]));
    return (perf.data ?? []).map((p) => ({ perf: p, trade: byId.get(p.trade_id) }));
  }, [perf.data, t]);
  const chartTrades = useMemo(() => t.filter((x) => x.trade_type === "buy" || x.trade_type === "sell"), [t]);

  return (
    <>
      <p><a href={href("analyse")}>← Alle selskaper</a></p>
      <h1 tabIndex={-1}>
        {head ? <>{head.sign ?? "?"} <span className="h1-sub">{head.name}</span></> : `Selskap ${id}`} <WatchStar id={id} />
      </h1>

      {sum.error && <ErrorBox error={sum.error} onRetry={sum.reload} />}
      {sum.loading && !sum.data && <Loading what="oppsummering" />}
      {sum.data && (
        <div className="stats">
          <Stat label="Høyeste score 180 d" value={fmtInt(sum.data.max_score_180d)} />
          <Stat label="Kjøpere 30 d" value={fmtInt(sum.data.buyers_30d)} sub={`${fmtInt(sum.data.sells_30d)} salg 30 d`} />
          <Stat label="Kjøpt 90 d (NOK)" value={fmtNok(sum.data.buy_value_90d_nok, true)} />
          <Stat label="Siste kjøp" value={fmtDate(sum.data.last_buy_date)} />
          <Stat label="Siste kurs" value={sum.data.last_close != null ? fmtNum(sum.data.last_close) : DASH} sub={sum.data.last_close_date ? fmtDate(sum.data.last_close_date) : "ingen kursdata"} />
          <Stat label="Siden siste kjøp" value={<Ret value={sum.data.ret_since_last_buy} />} />
        </div>
      )}
      {sum.data === null && !sum.loading && !sum.error && (
        <Empty title="Ingen oppsummering for selskapet">Selskapet har ingen innsidehandler siste 365 dager i issuer_signal_summary.</Empty>
      )}

      <section aria-labelledby="h-chart">
        <h2 id="h-chart">Kurs og innsidehandler</h2>
        {prices.error && <ErrorBox error={prices.error} onRetry={prices.reload} />}
        {prices.loading && !prices.data && <Loading what="kurser" />}
        {prices.data && prices.data.rows.length >= 2 && (
          <PriceChart prices={prices.data.rows} trades={chartTrades} name={head?.sign ?? `Selskap ${id}`} />
        )}
        {prices.data && prices.data.rows.length < 2 && (() => {
          const r = prices.data.rows.length === 1
            ? { title: "For få kursdager", text: "Bare én kursdag er lagret, så grafen kan ikke tegnes ennå." }
            : priceEmptyReason(prices.data.sym);
          return <Empty title={r.title}>{r.text}</Empty>;
        })()}
        <p className="muted small">Kursdata er fra en gratis, uoffisiell kilde og kan mangle eller ha hull. Ingen justering for utbytte eller splitt/spleis med mindre annet er oppgitt. Markørene er plassert på siste sluttkurs på eller før handelsdato.</p>
      </section>

      <section aria-labelledby="h-perf">
        <h2 id="h-perf">Utvikling etter innsidekjøp</h2>
        {perf.error && <ErrorBox error={perf.error} onRetry={perf.reload} />}
        {perf.loading && !perf.data && <Loading what="utvikling" />}
        {perf.data && perfRows.length === 0 && (
          <Empty title="Ingen avkastningsberegning tilgjengelig">
            Det finnes ingen qualifying innsidekjøp med kursdekning for dette selskapet. Det skyldes at det ikke har vært bekreftede ordinære kjøp, eller at kursdata mangler.
          </Empty>
        )}
        {perfRows.length > 0 && <PerformanceTable rows={perfRows} showIssuer={false} />}
      </section>

      <section aria-labelledby="h-hist">
        <h2 id="h-hist">Handelshistorikk</h2>
        {trades.error && <ErrorBox error={trades.error} onRetry={trades.reload} />}
        {trades.loading && !trades.data && <Loading what="handler" />}
        {trades.data && t.length === 0 && <Empty title="Ingen parsede handler for selskapet">Ingen strukturerte handler er registrert. Sjekk «Uparsede meldinger» under Handler.</Empty>}
        {t.length > 0 && <TradesTable rows={t} showIssuer={false} caption="Handelshistorikk for selskapet" />}
      </section>

      <Method />
      <Disclaimer />
    </>
  );
}

export default function Analysis({ route }: { route: Route }) {
  const id = route.sub ? Number(route.sub) : NaN;
  if (Number.isFinite(id)) return <Company key={id} id={id} />;
  return (
    <>
      <h1 tabIndex={-1}>Analyse</h1>
      <IssuerSearch />
      <Ranking />
      <WatchPerformance />
      <Method />
      <Disclaimer />
    </>
  );
}
