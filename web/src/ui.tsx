import { useState, type ReactNode } from "react";
import { api } from "./api";
import {
  amountText, confidenceLabel, DASH, fmtDate, fmtDateTime, fmtInt, fmtMoney, fmtNum, fmtPct, sourceLabel, tradeTypeIcon, tradeTypeLabel,
} from "./format";
import { href, useWatch } from "./hooks";
import type { ScoreItem, TradePerformance, TradeSignal } from "./types";

export const STRONG_SCORE = 60;

export function Loading({ what = "data" }: { what?: string }) {
  return <p className="muted" role="status">Laster {what} …</p>;
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="notice err-box" role="alert">
      <strong>Feil.</strong> {error}
      {onRetry && <> <button className="link" onClick={onRetry}>Prøv igjen</button></>}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <p className="muted">{children}</p>}
    </div>
  );
}

export function Disclaimer({ children }: { children?: ReactNode }) {
  return (
    <p className="muted disclaimer">
      {children ?? "Kjøp/salg og score er maskinell tolkning og heuristikk av meldingene fra Oslo Børs NewsWeb, og kan være feil. Les alltid originalmeldingen. Ikke finansiell rådgivning."}
    </p>
  );
}

export function IssuerLink({ id, sign, name }: { id: number | null; sign: string | null; name?: string | null }) {
  if (id == null) return <span><strong>{sign ?? "?"}</strong> {name && <span className="muted">{name}</span>}</span>;
  return (
    <a className="issuer-link" href={href("analyse", id)} title="Åpne analyse for selskapet">
      <strong>{sign ?? "?"}</strong>{name && <span className="muted"> {name}</span>}
    </a>
  );
}

export function WatchStar({ id }: { id: number | null }) {
  const { watch, toggle } = useWatch();
  if (id == null) return null;
  const on = watch.has(id);
  return (
    <button
      className={"star" + (on ? " on" : "")}
      aria-pressed={on}
      aria-label={on ? "Fjern fra mine aksjer" : "Legg til i mine aksjer"}
      title={on ? "Fjern fra mine aksjer" : "Legg til i mine aksjer"}
      onClick={() => toggle(id)}
    >{on ? "★" : "☆"}</button>
  );
}

// ---------------------------------------------------------------------------
// Badges (tekst + symbol, aldri bare farge)
// ---------------------------------------------------------------------------
export function TypeBadge({ t }: { t: Pick<TradeSignal, "trade_type" | "is_open_market"> }) {
  const cls = t.trade_type === "buy" ? "buy" : t.trade_type === "sell" ? "sell" : "other";
  return (
    <span className="type-cell">
      <span className={`badge ${cls}`}><span aria-hidden="true">{tradeTypeIcon[t.trade_type]}</span> {tradeTypeLabel[t.trade_type]}</span>
      {(t.trade_type === "buy" || t.trade_type === "sell") && (
        t.is_open_market
          ? <span className="micro" title="Bekreftet ordinær markedshandel">ordinær</span>
          : <span className="micro warn-t" title="Ikke bekreftet som ordinær markedshandel (kan være tildeling, opsjon, emisjon e.l.)">ikke ordinær</span>
      )}
    </span>
  );
}

export function ScoreBadge({ score }: { score: number | null }) {
  if (score == null) {
    return <span className="badge none" title="Score beregnes bare for bekreftede ordinære markedskjøp">ingen score</span>;
  }
  const strong = score >= STRONG_SCORE;
  return (
    <span
      className={"badge score " + (strong ? "strong" : score >= 40 ? "mid" : "low")}
      title={strong ? "Sterkt signal (score 60 eller mer). Heuristikk, ikke anbefaling." : "Score fra signalmodell v1. Heuristikk, ikke anbefaling."}
    >
      {strong && <span aria-hidden="true">★ </span>}{score}
      <span className="sr-only">{strong ? " av 100, sterkt signal" : " av 100"}</span>
    </span>
  );
}

export function ConfBadge({ confidence, source }: { confidence: TradeSignal["confidence"]; source: TradeSignal["source"] }) {
  return (
    <span
      className={"badge conf " + confidence}
      title={`Parserens sikkerhet: ${confidenceLabel[confidence]}. Kilde: ${source === "form" ? "strukturert skjema (KRT-1500)" : "fritekst i meldingen"}.`}
    >
      {confidenceLabel[confidence]} · {sourceLabel[source]}
    </span>
  );
}

export function ScoreBreakdown({ items, score }: { items: ScoreItem[] | null; score: number | null }) {
  if (!items || items.length === 0) {
    return <p className="muted">Ingen scoreforklaring: score beregnes bare for bekreftede ordinære markedskjøp.</p>;
  }
  const sum = items.reduce((s, i) => s + (i.known ? i.points : 0), 0);
  return (
    <ul className="breakdown" aria-label="Scoreforklaring">
      {items.map((i) => (
        <li key={i.key} className={i.known ? (i.points > 0 ? "plus" : i.points < 0 ? "minus" : "zero") : "unknown"}>
          <span>{i.label}</span>
          <span className="pts">
            {i.known ? `${i.points > 0 ? "+" : i.points < 0 ? "−" : ""}${Math.abs(i.points)} p` : "ukjent (0 p)"}
          </span>
        </li>
      ))}
      <li className="total"><span>Sum (maks 100)</span><span className="pts">{score ?? Math.max(0, Math.min(100, sum))} p</span></li>
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Avkastning: tegn + pil + farge
// ---------------------------------------------------------------------------
export function Ret({ value, reached = true, title }: { value: number | null | undefined; reached?: boolean; title?: string }) {
  if (value == null) {
    return <span className="muted" title={title ?? (reached ? "Ikke tilgjengelig" : "Ikke nådd ennå")}>{reached ? DASH : "ikke nådd"}</span>;
  }
  const v = Math.round(value * 1000) / 1000; // avrundet til 0,1 %
  const up = v > 0, down = v < 0;
  return (
    <span className={"ret " + (up ? "up" : down ? "down" : "flat")}>
      <span aria-hidden="true">{up ? "▲" : down ? "▼" : "•"}</span> {fmtPct(value)}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Handelstabell med utvidbare rader (brukes i Oversikt, Handler, Analyse)
// ---------------------------------------------------------------------------
function TradeDetail({ t }: { t: TradeSignal }) {
  const [body, setBody] = useState<{ text: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function load() {
    setBusy(true); setErr(null);
    try { setBody({ text: await api.messageBody(t.message_id) }); } catch { setErr("Kunne ikke hente meldingsteksten."); }
    setBusy(false);
  }
  return (
    <div className="detail-grid">
      <div>
        <h3>Scoreforklaring</h3>
        <ScoreBreakdown items={t.score_breakdown} score={t.score} />
        <p className="muted small">
          Signalmodell v1: kun bekreftede ordinære kjøp rangeres. Kriterier som ikke kan avgjøres vises som «ukjent» og gir 0 poeng. Score 60 eller mer regnes som «sterkt signal» (heuristikk, ikke anbefaling).
        </p>
      </div>
      <div>
        <h3>Detaljer</h3>
        <dl className="facts">
          <dt>Rolle</dt><dd>{t.insider_role ?? DASH}{t.role_class && t.role_class !== "unknown" ? ` (${t.role_class})` : ""}</dd>
          {(t.related_entity || t.is_closely_associated) && (<>
            <dt>Nærstående</dt><dd>{t.related_entity ?? "Nærstående person"}{t.is_closely_associated ? " (nærstående til innsider)" : ""}</dd>
          </>)}
          <dt>Handelsdato</dt><dd>{fmtDate(t.trade_date)}</dd>
          <dt>Publisert</dt><dd>{fmtDateTime(t.published_at)}</dd>
          <dt>Antall × pris</dt><dd>{t.quantity != null ? fmtNum(t.quantity) : DASH} × {t.price != null ? `${fmtNum(t.price)} ${t.currency ?? ""}` : DASH}</dd>
          <dt>Totalbeløp</dt>
          <dd>
            {t.total_amount != null ? fmtMoney(t.total_amount, t.currency) : DASH}
            {t.total_amount != null && t.total_amount_nok == null && <span className="muted"> (ikke omregnet til NOK)</span>}
          </dd>
          <dt>Parser</dt><dd>{confidenceLabel[t.confidence]} sikkerhet, fra {t.source === "form" ? "strukturert skjema" : "meldingstekst"}</dd>
          <dt>Klyngekjøpere 30 d</dt><dd>{fmtInt(t.cluster_buyers_30d)} <span className="muted">(ulike innsidere, per publisering)</span></dd>
          <dt>Salg 30 d</dt><dd>{fmtInt(t.sells_30d)} <span className="muted">(per publisering)</span></dd>
        </dl>
        <p className="row-links">
          <a href={t.url} target="_blank" rel="noopener noreferrer">Åpne original melding i NewsWeb ↗</a>
          {!body && <button className="link" onClick={load} disabled={busy}>{busy ? "Henter …" : "Vis meldingstekst"}</button>}
        </p>
        {err && <p className="err-t">{err}</p>}
        {body && (body.text ? <pre className="body">{body.text}</pre> : <p className="muted">Ingen meldingstekst lagret.</p>)}
        <p className="muted small">Kjøp/salg og score er maskinell tolkning. Verifiser alltid i originalmeldingen.</p>
      </div>
    </div>
  );
}

function TradeRow({ t, showIssuer, open, onToggle, cols }: { t: TradeSignal; showIssuer: boolean; open: boolean; onToggle: () => void; cols: number }) {
  const amt = amountText(t);
  const strong = t.score != null && t.score >= STRONG_SCORE;
  const detailId = `trade-detail-${t.trade_id}`;
  return (
    <>
      <tr className={"trade-row" + (strong ? " strong-row" : "") + (open ? " open" : "")}>
        <td data-label="Dato" className="date-td"><div className="date-cell">
          <button
            className="expander" aria-expanded={open} aria-controls={detailId}
            aria-label={`${open ? "Skjul" : "Vis"} detaljer for ${t.issuer_sign ?? "handel"} ${t.insider_name ?? ""}`}
            onClick={onToggle}
          ><span aria-hidden="true">{open ? "▾" : "▸"}</span></button>
          <span>
            <span className="d1">{fmtDate(t.trade_date)}</span>
            <span className="muted small d2">publ. {fmtDate(t.published_at)}</span>
          </span>
          </div>
        </td>
        {showIssuer && (
          <td data-label="Selskap" className="issuer-cell"><IssuerLink id={t.issuer_id} sign={t.issuer_sign} name={t.issuer_name} /> <WatchStar id={t.issuer_id} /></td>
        )}
        <td data-label="Innsider">
          <span className="d1">{t.insider_name ?? "Ukjent innsider"}</span>
          <span className="muted small d2">{t.insider_role ?? DASH}{t.is_closely_associated ? " · nærstående" : ""}</span>
        </td>
        <td data-label="Type"><TypeBadge t={t} /></td>
        <td data-label="Beløp" className="num">
          <span className="d1">{amt.text}</span>
          <span className="muted small d2">
            {amt.nok ? "NOK" : t.total_amount != null ? "ikke omregnet" : "beløp ukjent"}
            {t.quantity != null && ` · ${fmtNum(t.quantity)} stk`}
          </span>
        </td>
        <td data-label="Score"><ScoreBadge score={t.score} /></td>
        <td data-label="Kilde"><ConfBadge confidence={t.confidence} source={t.source} /></td>
        <td data-label="Melding"><a href={t.url} target="_blank" rel="noopener noreferrer" aria-label="Åpne original melding i NewsWeb (ny fane)">NewsWeb ↗</a></td>
      </tr>
      {open && (
        <tr className="detail-row" id={detailId}>
          <td colSpan={cols}><TradeDetail t={t} /></td>
        </tr>
      )}
    </>
  );
}

export function TradesTable({ rows, showIssuer = true, caption }: { rows: TradeSignal[]; showIssuer?: boolean; caption: string }) {
  const [openId, setOpenId] = useState<number | null>(null);
  const cols = showIssuer ? 8 : 7;
  return (
    <div className="table-wrap">
      <table className="resp trades">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Dato</th>
            {showIssuer && <th scope="col">Selskap</th>}
            <th scope="col">Innsider</th>
            <th scope="col">Type</th>
            <th scope="col" className="num">Beløp</th>
            <th scope="col">Score</th>
            <th scope="col">Kilde</th>
            <th scope="col">Melding</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <TradeRow key={t.trade_id} t={t} showIssuer={showIssuer} cols={cols} open={openId === t.trade_id}
              onToggle={() => setOpenId(openId === t.trade_id ? null : t.trade_id)} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Nøkkeltall-flis
// ---------------------------------------------------------------------------
export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub muted">{sub}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Ytelsestabell (avkastning etter innsidekjøp)
// ---------------------------------------------------------------------------
export interface PerfRow { perf: TradePerformance; trade: TradeSignal | undefined }

export function PerformanceTable({ rows, showIssuer }: { rows: PerfRow[]; showIssuer: boolean }) {
  return (
    <div className="table-wrap">
      <table className="resp perf">
        <caption className="sr-only">Utvikling etter innsidekjøp: avkastning fra entry-kurs etter publisering</caption>
        <thead>
          <tr>
            <th scope="col">Kjøpt</th>
            {showIssuer && <th scope="col">Selskap</th>}
            <th scope="col">Innsider</th>
            <th scope="col">Score</th>
            <th scope="col">Entry</th>
            <th scope="col" className="num">5 dager</th>
            <th scope="col" className="num">20 dager</th>
            <th scope="col" className="num">60 dager</th>
            <th scope="col" className="num">Til i dag</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ perf: p, trade: t }) => (
            <tr key={p.trade_id}>
              <td data-label="Kjøpt">
                <span className="d1">{fmtDate(t?.trade_date)}</span>
                {t && <span className="muted small d2">publ. {fmtDate(t.published_at)}</span>}
              </td>
              {showIssuer && <td data-label="Selskap"><IssuerLink id={p.issuer_id} sign={t?.issuer_sign ?? null} name={t?.issuer_name} /></td>}
              <td data-label="Innsider">{t ? <><span className="d1">{t.insider_name ?? "Ukjent"}</span><span className="muted small d2">{t.insider_role ?? DASH}</span></> : DASH}</td>
              <td data-label="Score"><ScoreBadge score={t?.score ?? null} /></td>
              <td data-label="Entry">
                <span className="d1">{fmtDate(p.entry_date)}</span>
                <span className="muted small d2">{p.entry_price != null ? `${fmtNum(p.entry_price)} kr` : "pris ukjent"} · {fmtInt(p.n_days)} kursdager</span>
              </td>
              <td data-label="5 dager" className="num"><Ret value={p.ret_5d} reached={(p.n_days ?? 0) >= 5} /></td>
              <td data-label="20 dager" className="num"><Ret value={p.ret_20d} reached={(p.n_days ?? 0) >= 20} /></td>
              <td data-label="60 dager" className="num"><Ret value={p.ret_60d} reached={(p.n_days ?? 0) >= 60} /></td>
              <td data-label="Til i dag" className="num"><Ret value={p.ret_to_date} />{p.last_date && <span className="muted small d2">per {fmtDate(p.last_date)}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Method() {
  return (
    <details className="method" open>
      <summary>Metode og begrensninger</summary>
      <ul>
        <li><strong>Entry:</strong> første handelsdag med kurs <em>etter</em> publiseringsdatoen for meldingen (ikke innsiderens egen kurs). Entry-pris er åpningskurs den dagen hvis den finnes, ellers sluttkurs.</li>
        <li><strong>Avkastning:</strong> sluttkurs N handelsdager etter entry sammenlignet med entry-pris, og utvikling til siste kjente kurs. «Ikke nådd» betyr at det ennå ikke har gått så mange handelsdager.</li>
        <li><strong>Kursdata</strong> kommer fra en gratis, uoffisiell kilde. Dekning kan mangle eller ha hull, og kursene er ikke justert for utbytte eller splitt/spleis med mindre annet er oppgitt.</li>
        <li><strong>Kun ordinære kjøp:</strong> bare bekreftede ordinære markedskjøp med høy/middels sikkerhet fra parseren er med. Beløp i utenlandsk valuta er ikke omregnet til NOK.</li>
        <li>Historisk utvikling er ingen prognose. Utvalget er lite og påvirkes av tilfeldigheter og generell markedsutvikling (ingen sammenligning mot indeks).</li>
        <li>Dette er et analyseverktøy, ikke finansiell rådgivning.</li>
      </ul>
    </details>
  );
}
