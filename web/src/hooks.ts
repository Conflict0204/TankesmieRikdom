import { createContext, useContext, useEffect, useState } from "react";

// ---------------------------------------------------------------------------
// Asynkron henting med lasting/feil. Beholder forrige data mens ny hentes.
// ---------------------------------------------------------------------------
export function explainError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/could not find the (table|view)|does not exist|PGRST205|42P01|schema cache/i.test(msg)) {
    return `Databasen mangler en tabell eller et view denne visningen trenger (kanskje er migrasjonen med signal-viewene ikke kjørt ennå). Detalj: ${msg}`;
  }
  if (/permission denied|row-level security|JWT|42501/i.test(msg)) {
    return `Ingen tilgang. Er e-posten godkjent (allowed_emails)? Detalj: ${msg}`;
  }
  return `Kunne ikke hente data: ${msg}`;
}

export interface AsyncState<T> { data: T | null; error: string | null; loading: boolean; reload: () => void }

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): AsyncState<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancel = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    fn().then(
      (data) => { if (!cancel) setState({ data, error: null, loading: false }); },
      (e) => { if (!cancel) setState({ data: null, error: explainError(e), loading: false }); },
    );
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// ---------------------------------------------------------------------------
// Hash-ruting (Vercel har rewrites; hash trenger det ikke, og krever ikke bibliotek)
// ---------------------------------------------------------------------------
export type Page = "oversikt" | "handler" | "analyse" | "aksjer" | "drift";
export interface Route { page: Page; sub: string | null }
const PAGES: Page[] = ["oversikt", "handler", "analyse", "aksjer", "drift"];

export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const page = PAGES.includes(parts[0] as Page) ? (parts[0] as Page) : "oversikt";
  return { page, sub: parts[1] ?? null };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const href = (page: Page, sub?: string | number | null) => `#/${page}${sub != null ? `/${sub}` : ""}`;

// ---------------------------------------------------------------------------
// Tema: mørkt er standard. Lys og «system» er valgfrie. Lagres i localStorage (kan feile i privat modus).
// ---------------------------------------------------------------------------
export type ThemePref = "dark" | "light" | "system";
const THEME_KEY = "innsideradar-theme";

export function readTheme(): ThemePref {
  try {
    const v = window.localStorage.getItem(THEME_KEY);
    if (v === "light" || v === "system" || v === "dark") return v;
  } catch { /* ignorert: standard er mørkt */ }
  return "dark";
}
export function applyTheme(t: ThemePref) {
  document.documentElement.dataset.theme = t;
}
export function useTheme(): [ThemePref, (t: ThemePref) => void] {
  const [t, setT] = useState<ThemePref>(readTheme);
  useEffect(() => { applyTheme(t); }, [t]);
  const set = (n: ThemePref) => {
    setT(n);
    try { window.localStorage.setItem(THEME_KEY, n); } catch { /* ignorert */ }
  };
  return [t, set];
}

// ---------------------------------------------------------------------------
// Mine aksjer (delt liste)
// ---------------------------------------------------------------------------
export interface WatchCtx {
  watch: Set<number>;
  ids: number[];
  toggle: (issuerId: number) => void;
}
export const WatchContext = createContext<WatchCtx>({ watch: new Set(), ids: [], toggle: () => {} });
export const useWatch = () => useContext(WatchContext);
