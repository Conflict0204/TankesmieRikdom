import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { configured, supabase } from "./supabase";
import { api, isMock } from "./api";
import Login from "./Login";
import Overview from "./Overview";
import Trades from "./Trades";
import Analysis from "./Analysis";
import Watchlist from "./Watchlist";
import Status from "./Status";
import { explainError, href, useAsync, useRoute, useTheme, WatchContext, type Page, type ThemePref } from "./hooks";
import { evaluateIngest } from "./status";

const NAV: { page: Page; label: string }[] = [
  { page: "oversikt", label: "Oversikt" },
  { page: "handler", label: "Handler" },
  { page: "analyse", label: "Analyse" },
  { page: "aksjer", label: "Mine aksjer" },
  { page: "drift", label: "Drift" },
];
const TITLES: Record<Page, string> = { oversikt: "Oversikt", handler: "Handler", analyse: "Analyse", aksjer: "Mine aksjer", drift: "Drift" };

function Shell({ email, onSignOut }: { email: string | null; onSignOut: () => void }) {
  const route = useRoute();
  const [theme, setTheme] = useTheme();
  const [watch, setWatch] = useState<Set<number>>(new Set());
  const [watchErr, setWatchErr] = useState<string | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const first = useRef(true);

  // Innhentingsstatus: lastes ved oppstart og friskes opp hvert 5. minutt.
  const ingest = useAsync(async () => {
    const [latest, ok] = await Promise.all([api.latestIngestRuns(1), api.lastSuccessfulRun()]);
    return { latest: latest[0] ?? null, ok };
  }, []);
  useEffect(() => {
    const t = setInterval(ingest.reload, 5 * 60_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const ev = useMemo(() => (ingest.data ? evaluateIngest(ingest.data) : null), [ingest.data]);

  useEffect(() => {
    api.watchlist().then((ids) => setWatch(new Set(ids)), (e) => setWatchErr(explainError(e)));
  }, []);

  const toggle = useCallback(async (issuerId: number) => {
    const has = watch.has(issuerId);
    const next = new Set(watch);
    if (has) next.delete(issuerId); else next.add(issuerId);
    setWatch(next);
    try {
      if (has) await api.removeWatch(issuerId); else await api.addWatch(issuerId, email);
      setWatchErr(null);
    } catch {
      setWatch(watch);
      setWatchErr("Kunne ikke oppdatere mine aksjer.");
    }
  }, [watch, email]);

  const ctx = useMemo(() => ({ watch, ids: [...watch].sort((a, b) => a - b), toggle }), [watch, toggle]);

  // Sidetittel og fokus ved sidebytte (hjelper skjermlesere og tastaturbrukere).
  useEffect(() => {
    document.title = `${TITLES[route.page]} · InnsideRadar`;
    if (first.current) { first.current = false; return; }
    window.scrollTo(0, 0);
    mainRef.current?.querySelector<HTMLElement>("h1")?.focus();
  }, [route.page, route.sub]);

  return (
    <WatchContext.Provider value={ctx}>
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); mainRef.current?.querySelector<HTMLElement>("h1")?.focus(); }}>Hopp til innhold</a>
      <header className="top">
        <a className="brand" href={href("oversikt")}>InnsideRadar</a>
        <nav className="main-nav" aria-label="Hovedmeny">
          {NAV.map((n) => (
            <a key={n.page} href={href(n.page)} aria-current={route.page === n.page ? "page" : undefined}
              className={route.page === n.page ? "active" : ""}>
              {n.label}{n.page === "aksjer" && watch.size > 0 ? ` (${watch.size})` : ""}
            </a>
          ))}
        </nav>
        <div className="top-right">
          <a className={`pill ${ev?.level ?? "none"}`} href={href("drift")} title="Status for innhenting fra NewsWeb">
            <span aria-hidden="true">{ev?.level === "error" ? "✕" : ev?.level === "warn" ? "⚠" : ev?.level === "ok" ? "●" : "○"}</span>{" "}
            {ev ? ev.short : ingest.error ? "Status ukjent" : "Laster …"}
          </a>
          <label className="theme">
            <span className="sr-only">Tema</span>
            <select value={theme} onChange={(e) => setTheme(e.target.value as ThemePref)} aria-label="Tema">
              <option value="dark">Mørkt</option>
              <option value="light">Lyst</option>
              <option value="system">System</option>
            </select>
          </label>
          {isMock ? <span className="badge warn">MOCK</span> : <button onClick={onSignOut}>Logg ut</button>}
        </div>
      </header>
      <main id="main" ref={mainRef} className="wrap">
        {watchErr && <div className="notice err-box" role="alert">{watchErr}</div>}
        {route.page === "oversikt" && <Overview ev={ev} ingestError={ingest.error} reloadIngest={ingest.reload} />}
        {route.page === "handler" && <Trades route={route} />}
        {route.page === "analyse" && <Analysis route={route} />}
        {route.page === "aksjer" && <Watchlist />}
        {route.page === "drift" && <Status />}
        <footer className="muted small">Kilde: Oslo Børs NewsWeb (uoffisielt API) og gratis kursdata. Maskinell tolkning og heuristikk. Ikke finansiell rådgivning.</footer>
      </main>
    </WatchContext.Provider>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [theme] = useTheme(); // sørger for at tema settes også på innloggingssiden

  useEffect(() => {
    if (isMock) { setReady(true); return; }
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true); });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);
  void theme;

  if (!configured && !isMock) {
    return <div className="wrap"><h1>InnsideRadar</h1><p className="err-t">Mangler VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Se README.</p></div>;
  }
  if (!ready) return <div className="wrap muted" role="status">Laster …</div>;
  if (!isMock && !session) return <Login />;
  return <Shell email={session?.user.email ?? null} onSignOut={() => supabase.auth.signOut()} />;
}
