// Adapter-grense for kursdata. Resten av fetch-prices kjenner bare `PriceSource`.
// Å bytte kilde = skriv en ny klasse som implementerer PriceSource og bytt i `createSource()`.

export interface PriceBar {
  date: string;          // YYYY-MM-DD, handelsdag i Europe/Oslo
  open: number | null;
  close: number;
  volume: number | null;
}

export interface PriceSeries {
  symbol: string;
  currency: string | null;
  bars: PriceBar[];      // stigende på dato, uten dubletter, kun gyldige close > 0
}

export interface FetchOptions {
  /** Hent fra og med denne datoen (YYYY-MM-DD). null = full historikk-backfill (1 år). */
  from: string | null;
  signal?: AbortSignal;
}

export interface PriceSource {
  readonly id: string;   // lagres i price_symbols.source / prices.source
  fetchDaily(symbol: string, opts: FetchOptions): Promise<PriceSeries>;
}

/** Symbolet finnes ikke hos kilden (404 / «No data found»). Telles mot deaktivering. */
export class NotFoundError extends Error {
  constructor(msg: string) { super(msg); this.name = "NotFoundError"; }
}
/** Kilden stryper oss (429). Kjøringen bør stoppe og prøve igjen senere. */
export class RateLimitError extends Error {
  constructor(msg: string) { super(msg); this.name = "RateLimitError"; }
}
/** Midlertidig feil (5xx, nettverk, ugyldig svar). Telles ikke mot deaktivering. */
export class TransientError extends Error {
  constructor(msg: string) { super(msg); this.name = "TransientError"; }
}

const osloDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit",
});
export const toOsloDate = (d: Date): string => osloDate.format(d);

const round4 = (n: number) => Math.round(n * 1e4) / 1e4;
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** Rene funksjon: Yahoo chart-JSON -> PriceSeries. Eksportert for test. */
export function parseYahooChart(symbol: string, json: unknown): PriceSeries {
  // deno-lint-ignore no-explicit-any
  const chart = (json as any)?.chart;
  const err = chart?.error;
  if (err) {
    const code = String(err.code ?? "");
    const desc = String(err.description ?? "");
    if (/not found|no data/i.test(code + " " + desc)) throw new NotFoundError(`${code}: ${desc}`);
    throw new TransientError(`Yahoo: ${code} ${desc}`);
  }
  const res = chart?.result?.[0];
  if (!res) throw new TransientError("Yahoo: tomt svar (ingen result)");
  const ts: unknown[] = res.timestamp ?? [];
  const q = res.indicators?.quote?.[0] ?? {};
  const byDate = new Map<string, PriceBar>();
  for (let i = 0; i < ts.length; i++) {
    const t = num(ts[i]);
    const close = num(q.close?.[i]);
    if (t === null || close === null || close <= 0) continue;   // hull/ugyldig: hoppes over, aldri fylt inn
    const open = num(q.open?.[i]);
    const vol = num(q.volume?.[i]);
    const date = toOsloDate(new Date(t * 1000));
    byDate.set(date, {                                          // siste vinner ved dublett
      date,
      open: open !== null && open > 0 ? round4(open) : null,
      close: round4(close),
      volume: vol,
    });
  }
  const bars = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const cur = res.meta?.currency;
  return { symbol, currency: typeof cur === "string" && cur ? cur : null, bars };
}

/**
 * Yahoo Finance chart-endepunkt (uoffisielt, uten nøkkel). Oslo Børs, Euronext Expand og Euronext Growth
 * ligger alle som <TICKER>.OL. Dekker ikke alt (se README).
 */
export class YahooSource implements PriceSource {
  readonly id = "yahoo";
  private hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  private hostIdx = 0;
  constructor(private timeoutMs = 12_000) {}

  async fetchDaily(symbol: string, opts: FetchOptions): Promise<PriceSeries> {
    const q = new URLSearchParams({ interval: "1d", includePrePost: "false" });
    if (opts.from === null) {
      q.set("range", "1y");
    } else {
      const p1 = Math.floor(Date.parse(opts.from + "T00:00:00Z") / 1000);
      q.set("period1", String(p1));
      q.set("period2", String(Math.floor(Date.now() / 1000) + 86_400));
    }
    // Veksle vert ved hver forespørsel (fordeler last; begge er samme tjeneste).
    const host = this.hosts[this.hostIdx++ % this.hosts.length];
    const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${q}`;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; InnsideRadar/1.0; privat bruk)", Accept: "application/json" },
        signal: opts.signal ?? AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new TransientError(`Nettverksfeil mot Yahoo: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.status === 429) { await res.body?.cancel(); throw new RateLimitError("Yahoo 429 Too Many Requests"); }
    if (res.status === 404) {
      await res.body?.cancel();
      throw new NotFoundError("Yahoo 404: symbolet finnes ikke");
    }
    if (!res.ok) { await res.body?.cancel(); throw new TransientError(`Yahoo HTTP ${res.status}`); }
    let json: unknown;
    try { json = await res.json(); } catch { throw new TransientError("Yahoo: ugyldig JSON"); }
    return parseYahooChart(symbol, json);
  }
}

export function createSource(id = "yahoo"): PriceSource {
  switch (id) {
    case "yahoo": return new YahooSource();
    default: throw new Error(`Ukjent kursleverandør: ${id}`);
  }
}
