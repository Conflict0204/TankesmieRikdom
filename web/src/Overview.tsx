import { useState } from "react";
import { api, daysAgoIso } from "./api";
import { DASH, fmtDate, fmtInt, fmtNok } from "./format";
import { href, useAsync } from "./hooks";
import type { IngestEval } from "./status";
import { Disclaimer, Empty, ErrorBox, IssuerLink, Loading, Ret, Stat, TradesTable } from "./ui";

export function IngestCard({ ev, error, onRetry }: { ev: IngestEval | null; error: string | null; onRetry: () => void }) {
  if (error) return <ErrorBox error={error} onRetry={onRetry} />;
  if (!ev) return <Loading what="innhentingsstatus" />;
  const cls = ev.level === "error" ? "err-box" : ev.level === "warn" ? "warn-box" : ev.level === "ok" ? "ok-box" : "info-box";
  const icon = ev.level === "error" ? "✕" : ev.level === "warn" ? "⚠" : ev.level === "ok" ? "✓" : "ℹ";
  return (
    <div className={`notice ${cls}`} role={ev.level === "error" || ev.level === "warn" ? "alert" : "status"}>
      <div className="notice-head"><span aria-hidden="true" className="notice-icon">{icon}</span> <strong>{ev.short}</strong>
        <a className="notice-link" href={href("drift")}>Detaljer under Drift</a></div>
      {ev.lines.map((l, i) => <p key={i} className="notice-line">{l.text}</p>)}
    </div>
  );
}

function KeyFigures() {
  const { data: k, error, loading, reload } = useAsync(() => api.keyFigures(daysAgoIso(30)), []);
  return (
    <section aria-labelledby="h-key">
      <h2 id="h-key">Nøkkeltall siste 30 dager</h2>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !k && <Loading what="nøkkeltall" />}
      {k && (
        <div className="stats">
          <Stat label="Meldinger" value={fmtInt(k.messages)} sub="innsidemeldinger publisert" />
          <Stat label="Handler registrert" value={fmtInt(k.trades)} sub="parset fra meldingene" />
          <Stat label="Kjøp" value={fmtInt(k.buys)} sub={`${fmtInt(k.openMarketBuys)} bekreftet ordinære`} />
          <Stat label="Salg" value={fmtInt(k.sells)} />
          <Stat label="Sum kjøpt (NOK)" value={k.buysWithKnownAmount > 0 ? fmtNok(k.sumBuyNok, true) : DASH}
            sub={`kjent i NOK for ${k.buysWithKnownAmount} av ${k.buys} kjøp`} />
          <Stat label="Sum solgt (NOK)" value={k.sellsWithKnownAmount > 0 ? fmtNok(k.sumSellNok, true) : DASH}
            sub={`kjent i NOK for ${k.sellsWithKnownAmount} av ${k.sells} salg`} />
        </div>
      )}
      {k && k.trades === 0 && (
        <Empty title="Ingen parsede handler siste 30 dager">
          Enten er det ikke publisert innsidehandler i perioden, eller parseren har ikke behandlet meldingene ennå. Se «Uparsede meldinger» under Handler og parse-status under Drift.
        </Empty>
      )}
      <p className="muted small">Beløp i utenlandsk valuta er ikke omregnet og telles ikke i NOK-summene. Tall bygger på maskinell tolkning av meldinger.</p>
    </section>
  );
}

function StrongSignals() {
  const [days, setDays] = useState(90);
  const { data, error, loading, reload } = useAsync(() => api.strongSignals(daysAgoIso(days), 12), [days]);
  return (
    <section aria-labelledby="h-strong">
      <div className="section-head">
        <h2 id="h-strong">Sterkeste signaler</h2>
        <label className="inline">Periode
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[30, 90, 180].map((d) => <option key={d} value={d}>Siste {d} dager</option>)}
          </select>
        </label>
        <a href={href("handler")}>Se alle handler →</a>
      </div>
      <p className="muted small">
        Bekreftede ordinære innsidekjøp (høy/middels parser-sikkerhet), sortert etter score og deretter nyeste. Score 60 eller mer er et «sterkt signal» (★). Åpne en rad for å se hvordan scoren er satt sammen.
        Kriterier: CEO/CFO (+25), beløp over 1 mill. NOK (+20), beholdning økt over 25 % (+15), minst 2 ulike innsidere kjøpte siste 30 dager (+25), bekreftet ordinært markedskjøp (+15), innsidesalg siste 30 dager (−25). Ukjente kriterier gir 0 poeng.
      </p>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data && <Loading what="signaler" />}
      {data && data.length === 0 && (
        <Empty title="Ingen kvalifiserte kjøp i perioden">
          Det finnes ingen bekreftede ordinære innsidekjøp med nok parser-sikkerhet siste {days} dager. Prøv en lengre periode.
        </Empty>
      )}
      {data && data.length > 0 && <TradesTable rows={data} caption={`Sterkeste innsidekjøp siste ${days} dager`} />}
    </section>
  );
}

function Clusters() {
  const { data, error, loading, reload } = useAsync(() => api.clusterBuys(), []);
  return (
    <section aria-labelledby="h-cluster">
      <h2 id="h-cluster">Klyngekjøp</h2>
      <p className="muted small">Selskaper der minst to ulike innsidere har kjøpt siste 30 dager.</p>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data && <Loading what="klyngekjøp" />}
      {data && data.length === 0 && <Empty title="Ingen klyngekjøp akkurat nå">Ingen selskaper har to eller flere ulike kjøpere siste 30 dager.</Empty>}
      {data && data.length > 0 && (
        <div className="table-wrap">
          <table className="resp">
            <caption className="sr-only">Selskaper med to eller flere ulike innsidekjøpere siste 30 dager</caption>
            <thead>
              <tr>
                <th scope="col">Selskap</th>
                <th scope="col" className="num">Kjøpere 30 d</th>
                <th scope="col" className="num">Kjøpt 90 d (NOK)</th>
                <th scope="col">Siste kjøp</th>
                <th scope="col" className="num">Høyeste score 180 d</th>
                <th scope="col" className="num">Siden siste kjøp</th>
              </tr>
            </thead>
            <tbody>
              {data.map((s) => (
                <tr key={s.issuer_id}>
                  <td data-label="Selskap"><IssuerLink id={s.issuer_id} sign={s.sign} name={s.name} /></td>
                  <td data-label="Kjøpere 30 d" className="num"><strong>{fmtInt(s.buyers_30d)}</strong></td>
                  <td data-label="Kjøpt 90 d (NOK)" className="num">{fmtNok(s.buy_value_90d_nok, true)}</td>
                  <td data-label="Siste kjøp">{fmtDate(s.last_buy_date)}</td>
                  <td data-label="Høyeste score 180 d" className="num">{fmtInt(s.max_score_180d)}</td>
                  <td data-label="Siden siste kjøp" className="num"><Ret value={s.ret_since_last_buy} title="Ingen kursdata eller entry ennå" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function Overview({ ev, ingestError, reloadIngest }: { ev: IngestEval | null; ingestError: string | null; reloadIngest: () => void }) {
  return (
    <>
      <h1 tabIndex={-1}>Oversikt</h1>
      <IngestCard ev={ev} error={ingestError} onRetry={reloadIngest} />
      <KeyFigures />
      <StrongSignals />
      <Clusters />
      <Disclaimer />
    </>
  );
}
