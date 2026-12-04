import { useEffect, useState } from "react";
import { api } from "./api";
import { dirLabel, fmtDateTime, parseStatusLabel } from "./format";
import { explainError, href, useDebounced, useWatch, type Route } from "./hooks";
import type { Message, TradeFilters, TradeKindFilter, TradeSignal, TradeSort, UnparsedFilters } from "./types";
import { Disclaimer, Empty, ErrorBox, IssuerLink, Loading, TradesTable, WatchStar } from "./ui";

const PAGE = 50;
const DEFAULT: TradeFilters = { q: "", days: 30, kind: "all", openMarketOnly: false, minScore: 0, watchIds: null, currency: "", sort: "date" };

function useTradePages(f: TradeFilters) {
  const key = JSON.stringify(f);
  const [ps, setPs] = useState({ key, page: 0 });
  const page = ps.key === key ? ps.page : 0;
  const [rows, setRows] = useState<TradeSignal[]>([]);
  const [count, setCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancel = false;
    setLoading(true); setError(null);
    api.tradeList(f, page, PAGE).then(
      (r) => {
        if (cancel) return;
        setRows((prev) => (page === 0 ? r.rows : [...prev, ...r.rows]));
        setCount(r.count);
        setLoading(false);
      },
      (e) => { if (!cancel) { setError(explainError(e)); setLoading(false); } },
    );
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, page, tick]);

  return {
    rows, count, loading, error, page,
    more: () => setPs({ key, page: page + 1 }),
    reload: () => { setPs({ key, page: 0 }); setTick((t) => t + 1); },
  };
}

function TradeList() {
  const { ids } = useWatch();
  const [f, setF] = useState<TradeFilters>(DEFAULT);
  const [onlyWatch, setOnlyWatch] = useState(false);
  const dq = useDebounced(f.q, 300);
  const effective: TradeFilters = { ...f, q: dq, watchIds: onlyWatch ? ids : null };
  const { rows, count, loading, error, more, reload } = useTradePages(effective);
  const set = <K extends keyof TradeFilters>(k: K, v: TradeFilters[K]) => setF((p) => ({ ...p, [k]: v }));
  const filtersActive = JSON.stringify({ ...f, q: "" }) !== JSON.stringify({ ...DEFAULT, q: "" }) || f.q !== "" || onlyWatch;
  const hasMore = count != null && rows.length < count;

  return (
    <section aria-labelledby="h-trades">
      <h2 id="h-trades" className="sr-only">Handler</h2>
      <form className="filters" role="search" aria-label="Filtrer handler" onSubmit={(e) => e.preventDefault()}>
        <label className="grow">Søk
          <input type="search" placeholder="Selskap, ticker eller innsider" value={f.q} onChange={(e) => set("q", e.target.value)} />
        </label>
        <label>Periode
          <select value={f.days} onChange={(e) => set("days", Number(e.target.value))}>
            {[7, 14, 30, 90, 180, 365].map((d) => <option key={d} value={d}>Siste {d} dager</option>)}
          </select>
        </label>
        <label>Type
          <select value={f.kind} onChange={(e) => set("kind", e.target.value as TradeKindFilter)}>
            <option value="all">Alle typer</option>
            <option value="buy">Kjøp</option>
            <option value="sell">Salg</option>
            <option value="other">Andre (tildeling, opsjon …)</option>
          </select>
        </label>
        <label>Min. score
          <select value={f.minScore} onChange={(e) => set("minScore", Number(e.target.value))}>
            {[0, 30, 40, 50, 60, 70, 80].map((n) => <option key={n} value={n}>{n === 0 ? "Ingen" : `${n}+`}</option>)}
          </select>
        </label>
        <label>Valuta
          <select value={f.currency} onChange={(e) => set("currency", e.target.value)}>
            <option value="">Alle</option>
            {["NOK", "EUR", "USD", "SEK", "DKK", "GBP"].map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label>Sorter
          <select value={f.sort} onChange={(e) => set("sort", e.target.value as TradeSort)}>
            <option value="date">Nyeste først</option>
            <option value="score">Høyeste score</option>
            <option value="amount">Største beløp (NOK)</option>
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={f.openMarketOnly} onChange={(e) => set("openMarketOnly", e.target.checked)} /> Kun ordinære markedshandler</label>
        <label className="check"><input type="checkbox" checked={onlyWatch} onChange={(e) => setOnlyWatch(e.target.checked)} /> Kun mine aksjer</label>
        {filtersActive && <button type="button" className="link" onClick={() => { setF(DEFAULT); setOnlyWatch(false); }}>Nullstill filtre</button>}
      </form>

      <p className="muted small" role="status" aria-live="polite">
        {count != null ? `${count} handler funnet${rows.length < count ? ` (viser ${rows.length})` : ""}` : " "}
        {f.currency === "" && " · Beløp vises i NOK når det er kjent, ellers i original valuta."}
      </p>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && rows.length === 0 && !error && <Loading what="handler" />}
      {!loading && !error && rows.length === 0 && (
        <Empty title="Ingen handler funnet">
          {filtersActive ? "Ingen handler samsvarer med filtrene. Prøv å utvide perioden eller nullstille filtre." : "Det er ingen parsede handler i perioden. Sjekk «Uparsede meldinger» og Drift."}
          {onlyWatch && ids.length === 0 && " Du har ingen aksjer i «Mine aksjer» ennå."}
        </Empty>
      )}
      {rows.length > 0 && <TradesTable rows={rows} caption="Innsidehandler. Hver rad kan åpnes for scoreforklaring og detaljer." />}
      {hasMore && (
        <p className="center"><button onClick={more} disabled={loading}>{loading ? "Henter …" : `Vis flere (${count! - rows.length} igjen)`}</button></p>
      )}
      <Disclaimer />
    </section>
  );
}

// ---------------------------------------------------------------------------
// Uparsede meldinger
// ---------------------------------------------------------------------------
function UnparsedItem({ m }: { m: Message }) {
  const [body, setBody] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function load() {
    setBusy(true); setErr(null);
    try { setBody(await api.messageBody(m.message_id)); } catch { setErr("Kunne ikke hente meldingsteksten."); }
    setBusy(false);
  }
  return (
    <li className="card">
      <div className="meta">
        <WatchStar id={m.issuer_id} />
        <IssuerLink id={m.issuer_id} sign={m.issuer_sign} name={m.issuer_name} />
        <span className="muted">{fmtDateTime(m.published_at)}</span>
        <span className={"badge parse " + m.parse_status}>{parseStatusLabel[m.parse_status]}</span>
        {m.direction_guess && m.direction_guess !== "unclear" && (
          <span className={"badge " + (m.direction_guess === "buy" ? "buy" : "sell")} title="Heuristikk fra meldingsteksten, ikke verifisert">
            <span aria-hidden="true">{m.direction_guess === "buy" ? "▲" : "▼"}</span> {dirLabel[m.direction_guess]} (gjetning)
          </span>
        )}
        {m.is_correction && <span className="badge other">korrigering</span>}
        {m.num_attachments > 0 && <span className="badge other">{m.num_attachments} vedlegg</span>}
      </div>
      <div className="card-title">{m.title}</div>
      {m.parse_error && <p className="muted small">Parse-feil: {m.parse_error}</p>}
      <div className="meta">
        <a href={m.url} target="_blank" rel="noopener noreferrer">Åpne i NewsWeb ↗</a>
        {body === undefined && <button className="link" onClick={load} disabled={busy}>{busy ? "Henter …" : "Vis tekst"}</button>}
        {body !== undefined && <button className="link" onClick={() => setBody(undefined)}>Skjul tekst</button>}
      </div>
      {err && <p className="err-t">{err}</p>}
      {body !== undefined && (body ? <pre className="body">{body}</pre> : <p className="muted">Ingen meldingstekst lagret.</p>)}
    </li>
  );
}

function Unparsed() {
  const [f, setF] = useState<UnparsedFilters>({ q: "", days: 30, status: "all" });
  const dq = useDebounced(f.q, 300);
  const key = JSON.stringify({ ...f, q: dq });
  const [ps, setPs] = useState({ key, page: 0 });
  const page = ps.key === key ? ps.page : 0;
  const [rows, setRows] = useState<Message[]>([]);
  const [count, setCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancel = false;
    setLoading(true); setError(null);
    api.unparsed({ ...f, q: dq }, page, PAGE).then(
      (r) => { if (cancel) return; setRows((p) => (page === 0 ? r.rows : [...p, ...r.rows])); setCount(r.count); setLoading(false); },
      (e) => { if (!cancel) { setError(explainError(e)); setLoading(false); } },
    );
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, page, tick]);

  const hasMore = count != null && rows.length < count;
  return (
    <section aria-labelledby="h-unparsed">
      <h2 id="h-unparsed" className="sr-only">Uparsede meldinger</h2>
      <p className="muted small">
        Meldinger der parseren ikke har funnet strukturerte handler (ingen handler funnet, parsing feilet eller venter). Kjøp/salg her er kun en gjetning fra meldingsteksten.
        Les meldingen i NewsWeb for å se hva som faktisk skjedde.
      </p>
      <form className="filters" role="search" aria-label="Filtrer uparsede meldinger" onSubmit={(e) => e.preventDefault()}>
        <label className="grow">Søk
          <input type="search" placeholder="Selskap, ticker eller tittel" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        </label>
        <label>Periode
          <select value={f.days} onChange={(e) => setF({ ...f, days: Number(e.target.value) })}>
            {[7, 14, 30, 90, 180, 365].map((d) => <option key={d} value={d}>Siste {d} dager</option>)}
          </select>
        </label>
        <label>Status
          <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as UnparsedFilters["status"] })}>
            <option value="all">Alle uparsede</option>
            <option value="no_trades">Ingen handler funnet</option>
            <option value="failed">Parsing feilet</option>
            <option value="pending">Venter</option>
          </select>
        </label>
      </form>
      <p className="muted small" role="status" aria-live="polite">{count != null ? `${count} meldinger` : " "}</p>
      {error && <ErrorBox error={error} onRetry={() => { setPs({ key, page: 0 }); setTick((t) => t + 1); }} />}
      {loading && rows.length === 0 && !error && <Loading what="meldinger" />}
      {!loading && !error && rows.length === 0 && <Empty title="Ingen uparsede meldinger">Alle meldinger i perioden er behandlet av parseren, eller ingen samsvarer med filtrene.</Empty>}
      <ul className="cards">{rows.map((m) => <UnparsedItem key={m.message_id} m={m} />)}</ul>
      {hasMore && <p className="center"><button onClick={() => setPs({ key, page: page + 1 })} disabled={loading}>{loading ? "Henter …" : `Vis flere (${count! - rows.length} igjen)`}</button></p>}
    </section>
  );
}

export default function Trades({ route }: { route: Route }) {
  const unparsed = route.sub === "uparsede";
  return (
    <>
      <h1 tabIndex={-1}>Handler</h1>
      <nav className="subnav" aria-label="Visning">
        <a aria-current={!unparsed ? "page" : undefined} className={!unparsed ? "active" : ""} href={href("handler")}>Handler</a>
        <a aria-current={unparsed ? "page" : undefined} className={unparsed ? "active" : ""} href={href("handler", "uparsede")}>Uparsede meldinger</a>
      </nav>
      {unparsed ? <Unparsed /> : <TradeList />}
    </>
  );
}
