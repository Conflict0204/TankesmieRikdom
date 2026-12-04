// Ren kjernelogikk for fetch-prices (ingen Supabase-avhengighet, kan testes mot ekte kilde med minne-lager).
import {
  NotFoundError, type PriceBar, type PriceSource, RateLimitError, toOsloDate, TransientError,
} from "./source.ts";

export const MAX_404_BEFORE_DEACTIVATE = 6;   // ≈ 3 hverdager med to cron-kjøringer
export const FRESH_HOURS = 3;                 // OK-oppdatert nylig => hoppes over (med mindre force/backfill/issuer_id)
export const OVERLAP_DAYS = 5;                // henter litt overlapp slik at siste (evt. delvise) dager rettes
export const TIME_BUDGET_MS = 40_000;
export const CONCURRENCY = 3;
export const PAUSE_MS = 350;                  // pause mellom hver forespørsel per arbeider

export interface SymbolRow {
  issuer_id: number;
  symbol: string;
  source: string;
  active: boolean;
  last_ok_at: string | null;
  last_error: string | null;
  fail_count: number;
}

export interface PriceStore {
  lastDate(issuerId: number): Promise<string | null>;
  upsertBars(issuerId: number, bars: PriceBar[], currency: string | null, source: string): Promise<number>;
  markOk(issuerId: number, nowIso: string): Promise<void>;
  markError(issuerId: number, error: string, failCount: number, deactivate: boolean): Promise<void>;
}

export interface RunOptions {
  backfill?: boolean;
  force?: boolean;
  dry?: boolean;
  budgetMs?: number;
  concurrency?: number;
  pauseMs?: number;
  now?: Date;
}

export interface RunResult {
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  skipped_fresh: number;
  remaining: number;
  bars_fetched: number;
  bars_upserted: number;
  deactivated: string[];
  halted_by_rate_limit: boolean;
  out_of_time: boolean;
  elapsed_ms: number;
  errors: { symbol: string; error: string }[];
  dry_sample: { symbol: string; from: string | null; bars: number; first: string | null; last: string | null; currency: string | null }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Fra-dato for henting: null = full 1 år-backfill. */
export function fromDateFor(last: string | null, backfill: boolean): string | null {
  if (backfill || !last) return null;
  return addDays(last, -OVERLAP_DAYS);
}

/** Rekkefølge: aldri oppdatert først, deretter eldst oppdatert. */
export function sortOldestFirst<T extends { last_ok_at: string | null }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    if (a.last_ok_at === b.last_ok_at) return 0;
    if (a.last_ok_at === null) return -1;
    if (b.last_ok_at === null) return 1;
    return a.last_ok_at.localeCompare(b.last_ok_at);
  });
}

export function isFresh(row: SymbolRow, now: Date): boolean {
  if (!row.last_ok_at || row.last_error) return false;
  return now.getTime() - Date.parse(row.last_ok_at) < FRESH_HOURS * 3_600_000;
}

/** Dagens bar i Oslo regnes som ufullstendig før børsen er sikkert stengt (16:25 + auksjon) og droppes. */
export function dropIncompleteToday(bars: PriceBar[], now: Date): PriceBar[] {
  const today = toOsloDate(now);
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Oslo", hour: "2-digit", hour12: false }).format(now));
  const closed = hour >= 17;
  return closed ? bars : bars.filter((b) => b.date < today);
}

export async function mapLimit<T>(items: T[], limit: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx]);
    }
  }));
}

export async function runPriceFetch(
  symbols: SymbolRow[], source: PriceSource, store: PriceStore, opts: RunOptions = {},
): Promise<RunResult> {
  const t0 = Date.now();
  const now = opts.now ?? new Date();
  const budget = opts.budgetMs ?? TIME_BUDGET_MS;
  const res: RunResult = {
    total: symbols.length, processed: 0, succeeded: 0, failed: 0, skipped_fresh: 0, remaining: 0,
    bars_fetched: 0, bars_upserted: 0, deactivated: [], halted_by_rate_limit: false, out_of_time: false,
    elapsed_ms: 0, errors: [], dry_sample: [],
  };
  const force = !!(opts.force || opts.backfill);
  const queue: SymbolRow[] = [];
  for (const r of sortOldestFirst(symbols)) {
    if (!force && isFresh(r, now)) res.skipped_fresh++;
    else queue.push(r);
  }

  let rateLimitHits = 0;
  let next = 0;
  const worker = async () => {
    while (true) {
      if (res.halted_by_rate_limit) return;
      if (Date.now() - t0 > budget) { res.out_of_time = true; return; }
      const idx = next++;
      if (idx >= queue.length) return;
      const row = queue[idx];
      res.processed++;
      try {
        const last = await store.lastDate(row.issuer_id);
        const from = fromDateFor(last, !!opts.backfill);
        let series;
        try {
          series = await source.fetchDaily(row.symbol, { from });
        } catch (e) {
          if (e instanceof TransientError) { await sleep(1500); series = await source.fetchDaily(row.symbol, { from }); } // ett nytt forsøk
          else throw e;
        }
        const bars = dropIncompleteToday(series.bars, now);
        res.bars_fetched += bars.length;
        if (opts.dry) {
          res.dry_sample.push({ symbol: row.symbol, from, bars: bars.length, first: bars[0]?.date ?? null,
            last: bars.at(-1)?.date ?? null, currency: series.currency });
          res.succeeded++;
        } else if (bars.length === 0 && from === null) {
          // full backfill uten en eneste gyldig kurs: behandles som manglende dekning
          throw new NotFoundError("Ingen kursdata funnet hos kilden");
        } else {
          if (bars.length) res.bars_upserted += await store.upsertBars(row.issuer_id, bars, series.currency, source.id);
          await store.markOk(row.issuer_id, new Date().toISOString());
          res.succeeded++;
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (e instanceof RateLimitError) {
          rateLimitHits++;
          if (rateLimitHits >= 2) res.halted_by_rate_limit = true;
          res.errors.push({ symbol: row.symbol, error: msg });
          res.failed++;
          if (!opts.dry) await store.markError(row.issuer_id, "Midlertidig: kilden stryper forespørsler (429)", row.fail_count, false);
        } else if (e instanceof NotFoundError) {
          res.failed++;
          res.errors.push({ symbol: row.symbol, error: msg });
          const fc = row.fail_count + 1;
          const deactivate = fc >= MAX_404_BEFORE_DEACTIVATE;
          if (deactivate) res.deactivated.push(row.symbol);
          if (!opts.dry) {
            await store.markError(
              row.issuer_id,
              deactivate
                ? `Deaktivert: ikke funnet hos kilden etter ${fc} forsøk (${msg})`
                : `Ikke funnet hos kilden (${msg}), forsøk ${fc}/${MAX_404_BEFORE_DEACTIVATE}`,
              fc, deactivate,
            );
          }
        } else {
          res.failed++;
          res.errors.push({ symbol: row.symbol, error: msg });
          if (!opts.dry) await store.markError(row.issuer_id, `Midlertidig feil: ${msg}`.slice(0, 300), row.fail_count, false);
        }
      }
      await sleep(opts.pauseMs ?? PAUSE_MS);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? CONCURRENCY, queue.length) }, worker));
  res.remaining = Math.max(0, queue.length - Math.min(next, queue.length));
  res.elapsed_ms = Date.now() - t0;
  return res;
}
