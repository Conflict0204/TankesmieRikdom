import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { amountText, fmtDate, fmtDateTime, fmtInt } from "./format";
import { href, useAsync, useDebounced, useWatch } from "./hooks";
import type { Issuer, TradeSignal } from "./types";
import { Disclaimer, Empty, ErrorBox, IssuerLink, Loading, Ret, ScoreBadge, TypeBadge } from "./ui";

export default function Watchlist() {
  const { ids, watch, toggle } = useWatch();
  const idKey = ids.join(",");
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 250);
  const [hits, setHits] = useState<Issuer[]>([]);

  const data = useAsync(async () => {
    if (ids.length === 0) return { acts: [], sums: [], trades: [] as TradeSignal[] };
    const [acts, sums, trades] = await Promise.all([api.watchActivity(ids), api.summaries(ids), api.watchTrades(ids, false)]);
    return { acts, sums, trades };
  }, [idKey]);

  useEffect(() => {
    let cancel = false;
    if (dq.trim().length < 2) { setHits([]); return; }
    api.searchIssuers(dq).then((h) => { if (!cancel) setHits(h); }, () => { if (!cancel) setHits([]); });
    return () => { cancel = true; };
  }, [dq]);

  const rows = useMemo(() => {
    const d = data.data;
    if (!d) return [];
    const sumBy = new Map(d.sums.map((s) => [s.issuer_id, s]));
    const lastTrade = new Map<number, TradeSignal>();
    for (const t of d.trades) if (t.issuer_id != null && !lastTrade.has(t.issuer_id)) lastTrade.set(t.issuer_id, t); // sortert nyeste først
    return d.acts
      .map((a) => ({ a, s: sumBy.get(a.issuer_id) ?? null, t: lastTrade.get(a.issuer_id) ?? null }))
      .sort((x, y) => (y.s?.max_score_180d ?? -1) - (x.s?.max_score_180d ?? -1) || y.a.msgs_90d - x.a.msgs_90d);
  }, [data.data]);

  return (
    <>
      <h1 tabIndex={-1}>Mine aksjer</h1>
      <div className="search-box">
        <label>Legg til aksje
          <input type="search" placeholder="Ticker eller navn" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
        </label>
        {hits.length > 0 && (
          <ul className="hits" aria-label="Søkeresultater">
            {hits.map((h) => (
              <li key={h.issuer_id}>
                <button className="link" onClick={() => { if (!watch.has(h.issuer_id)) toggle(h.issuer_id); setQ(""); }} disabled={watch.has(h.issuer_id)}>
                  <span aria-hidden="true">{watch.has(h.issuer_id) ? "★" : "☆"}</span> <strong>{h.sign ?? "?"}</strong> <span className="muted">{h.name}</span>
                  {watch.has(h.issuer_id) && <span className="muted small"> (allerede lagt til)</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">Kun selskaper med innsidemeldinger i databasen kan velges. Listen deles mellom begge brukere.</p>
      </div>

      {ids.length === 0 && <Empty title="Ingen valgte aksjer ennå">Søk over, eller bruk ☆ i handelslisten, for å følge et selskap.</Empty>}
      {data.error && <ErrorBox error={data.error} onRetry={data.reload} />}
      {data.loading && !data.data && ids.length > 0 && <Loading what="aksjer" />}
      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="resp">
            <caption className="sr-only">Mine aksjer med siste handel og score</caption>
            <thead>
              <tr>
                <th scope="col">Aksje</th>
                <th scope="col">Siste handel</th>
                <th scope="col">Score</th>
                <th scope="col" className="num">Kjøpere 30 d</th>
                <th scope="col" className="num">Meldinger 30/90 d</th>
                <th scope="col" className="num">Siden siste kjøp</th>
                <th scope="col"><span className="sr-only">Handlinger</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ a, s, t }) => (
                <tr key={a.issuer_id}>
                  <td data-label="Aksje"><IssuerLink id={a.issuer_id} sign={a.sign} name={a.name} /></td>
                  <td data-label="Siste handel">
                    {t ? (
                      <>
                        <TypeBadge t={t} />
                        <span className="d2 small">{t.insider_name ?? "Ukjent"} · {fmtDate(t.trade_date)} · {amountText(t).text}</span>
                      </>
                    ) : <span className="muted" title="Ingen parsede handler siste 365 dager">ingen parsede handler</span>}
                    {a.last_message_at && <span className="muted small d2">siste melding {fmtDateTime(a.last_message_at)}</span>}
                  </td>
                  <td data-label="Score">
                    <ScoreBadge score={s?.max_score_180d ?? null} />
                    {s?.max_score_180d != null && <span className="muted small d2">høyeste siste 180 d</span>}
                  </td>
                  <td data-label="Kjøpere 30 d" className="num">{fmtInt(s?.buyers_30d)}</td>
                  <td data-label="Meldinger 30/90 d" className="num">{a.msgs_30d} / {a.msgs_90d}</td>
                  <td data-label="Siden siste kjøp" className="num"><Ret value={s?.ret_since_last_buy} /></td>
                  <td data-label="Handlinger" className="actions">
                    <a href={href("analyse", a.issuer_id)}>Analyse</a>{" "}
                    <button className="link" aria-label={`Fjern ${a.sign ?? a.name} fra mine aksjer`} onClick={() => toggle(a.issuer_id)}>Fjern</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Disclaimer />
    </>
  );
}
