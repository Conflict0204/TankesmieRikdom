// Tester for kjernelogikken (uten database). Kjør:
//   deno test --allow-net=query1.finance.yahoo.com,query2.finance.yahoo.com --allow-env supabase/functions/fetch-prices/
//   LIVE=1 deno test ...      (tar også med tester mot ekte Yahoo)
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  addDays, dropIncompleteToday, fromDateFor, MAX_404_BEFORE_DEACTIVATE, type PriceStore, runPriceFetch,
  sortOldestFirst, type SymbolRow,
} from "./core.ts";
import {
  NotFoundError, parseYahooChart, type PriceBar, type PriceSeries, type PriceSource, RateLimitError, YahooSource,
} from "./source.ts";

class MemStore implements PriceStore {
  rows = new Map<number, Map<string, PriceBar & { currency: string | null }>>();
  ok = new Map<number, string>();
  err = new Map<number, { error: string; failCount: number; deactivate: boolean }>();
  lastDate(id: number) { const m = this.rows.get(id); return Promise.resolve(m && m.size ? [...m.keys()].sort().at(-1)! : null); }
  upsertBars(id: number, bars: PriceBar[], currency: string | null) {
    const m = this.rows.get(id) ?? new Map();
    for (const b of bars) m.set(b.date, { ...b, currency });
    this.rows.set(id, m);
    return Promise.resolve(bars.length);
  }
  markOk(id: number, now: string) { this.ok.set(id, now); this.err.delete(id); return Promise.resolve(); }
  markError(id: number, error: string, failCount: number, deactivate: boolean) { this.err.set(id, { error, failCount, deactivate }); return Promise.resolve(); }
}
const sym = (id: number, symbol: string, extra: Partial<SymbolRow> = {}): SymbolRow =>
  ({ issuer_id: id, symbol, source: "fake", active: true, last_ok_at: null, last_error: null, fail_count: 0, ...extra });
const bar = (date: string, close = 10): PriceBar => ({ date, open: close - 1, close, volume: 100 });
const fast = { pauseMs: 0, now: new Date("2026-12-04T20:00:00Z") };

Deno.test("parseYahooChart: hull (null close) hoppes over, dato i Oslo-tid, dubletter, avrunding, valuta", () => {
  const t = (iso: string) => Math.floor(Date.parse(iso) / 1000);
  const s = parseYahooChart("X.OL", { chart: { error: null, result: [{
    meta: { currency: "NOK" },
    timestamp: [t("2026-03-02T08:00:00Z"), t("2026-03-03T08:00:00Z"), t("2026-03-04T08:00:00Z"), t("2026-03-04T08:00:00Z"), t("2026-07-01T07:00:00Z")],
    indicators: { quote: [{
      open: [99.00000001, null, 0, 101.123456, 50],
      close: [100.20000076, null, 102, 103.5, 51],
      volume: [10, null, 5, 6, 7],
    }] },
  }] } });
  assertEquals(s.currency, "NOK");
  assertEquals(s.bars.map((b) => b.date), ["2026-03-02", "2026-03-04", "2026-07-01"]);
  assertEquals(s.bars[0], { date: "2026-03-02", open: 99, close: 100.2, volume: 10 });
  assertEquals(s.bars[1].close, 103.5);          // siste dublett vinner
  assertEquals(s.bars[1].open, 101.1235);
});

Deno.test("parseYahooChart: Not Found -> NotFoundError; tomt resultat -> TransientError", () => {
  let thrown: unknown;
  try { parseYahooChart("X.OL", { chart: { result: null, error: { code: "Not Found", description: "No data found, symbol may be delisted" } } }); } catch (e) { thrown = e; }
  assert(thrown instanceof NotFoundError);
  try { parseYahooChart("X.OL", { chart: { result: null, error: null } }); thrown = null; } catch (e) { thrown = e; }
  assertEquals((thrown as Error).name, "TransientError");
});

Deno.test("fromDateFor / sortOldestFirst / dropIncompleteToday", () => {
  assertEquals(fromDateFor(null, false), null);
  assertEquals(fromDateFor("2026-12-01", true), null);
  assertEquals(fromDateFor("2026-12-01", false), "2026-11-26");
  assertEquals(addDays("2026-03-01", -1), "2026-02-28");
  assertEquals(sortOldestFirst([{ last_ok_at: "2026-01-02" }, { last_ok_at: null }, { last_ok_at: "2026-01-01" }]).map((r) => r.last_ok_at), [null, "2026-01-01", "2026-01-02"]);
  const bars = [bar("2026-12-03"), bar("2026-12-04")];
  assertEquals(dropIncompleteToday(bars, new Date("2026-12-04T12:00:00Z")).length, 1);   // 13:00 Oslo: børsen åpen
  assertEquals(dropIncompleteToday(bars, new Date("2026-12-04T16:30:00Z")).length, 2);   // 17:30 Oslo: stengt
});

Deno.test("runPriceFetch: 404 teller opp og deaktiverer etter terskel; andre feil teller ikke", async () => {
  const src: PriceSource = { id: "fake", fetchDaily: () => Promise.reject(new NotFoundError("404")) };
  const store = new MemStore();
  const r1 = await runPriceFetch([sym(1, "A.OL", { fail_count: MAX_404_BEFORE_DEACTIVATE - 1 }), sym(2, "B.OL")], src, store, fast);
  assertEquals(r1.failed, 2);
  assertEquals(r1.deactivated, ["A.OL"]);
  assertEquals(store.err.get(1)!.deactivate, true);
  assertEquals(store.err.get(2), { error: `Ikke funnet hos kilden (404), forsøk 1/${MAX_404_BEFORE_DEACTIVATE}`, failCount: 1, deactivate: false });
  const src2: PriceSource = { id: "fake", fetchDaily: () => Promise.reject(new Error("boom")) };
  const store2 = new MemStore();
  await runPriceFetch([sym(3, "C.OL", { fail_count: 4 })], src2, store2, fast);
  assertEquals(store2.err.get(3)!.failCount, 4);   // uendret
  assertEquals(store2.err.get(3)!.deactivate, false);
});

Deno.test("runPriceFetch: backfill første gang, deretter inkrementelt; hopper over ferske; ingen fabrikkerte rader", async () => {
  const calls: (string | null)[] = [];
  const src: PriceSource = {
    id: "fake",
    fetchDaily(symbol, o): Promise<PriceSeries> {
      calls.push(o.from);
      // Kilden har hull: ingen kurs 2026-12-02
      return Promise.resolve({ symbol, currency: "NOK", bars: [bar("2026-12-01"), bar("2026-12-03"), bar("2026-12-04")].filter((b) => !o.from || b.date >= o.from) });
    },
  };
  const store = new MemStore();
  const r1 = await runPriceFetch([sym(1, "A.OL")], src, store, fast);
  assertEquals(calls, [null]);
  assertEquals(r1.bars_upserted, 3);
  assertEquals([...store.rows.get(1)!.keys()], ["2026-12-01", "2026-12-03", "2026-12-04"]);   // 12-02 finnes ikke
  const r2 = await runPriceFetch([sym(1, "A.OL", { last_ok_at: new Date(fast.now.getTime() - 3_600_000).toISOString() })], src, store, fast);
  assertEquals(r2.skipped_fresh, 1);
  assertEquals(calls.length, 1);
  const r3 = await runPriceFetch([sym(1, "A.OL", { last_ok_at: "2026-12-01T00:00:00Z" })], src, store, fast);
  assertEquals(calls[1], "2026-11-29");   // siste lagrede 12-04 minus 5 dager overlapp = 11-29
  assertEquals(r3.succeeded, 1);
  const r4 = await runPriceFetch([sym(1, "A.OL", { last_ok_at: new Date(fast.now.getTime() - 3_600_000).toISOString() })], src, store, { ...fast, force: true });
  assertEquals(r4.skipped_fresh, 0);
  assertEquals(calls.length, 3);
});

Deno.test("runPriceFetch: tom backfill = manglende dekning (feil), tom inkrementell = OK", async () => {
  const src: PriceSource = { id: "fake", fetchDaily: (s) => Promise.resolve({ symbol: s, currency: null, bars: [] }) };
  const store = new MemStore();
  const r = await runPriceFetch([sym(1, "A.OL")], src, store, fast);
  assertEquals(r.failed, 1);
  store.rows.set(2, new Map([["2026-12-01", { ...bar("2026-12-01"), currency: "NOK" }]]));
  const r2 = await runPriceFetch([sym(2, "B.OL")], src, store, fast);
  assertEquals(r2.succeeded, 1);
});

Deno.test("runPriceFetch: 429 stopper kjøringen (circuit breaker) uten å deaktivere", async () => {
  let n = 0;
  const src: PriceSource = { id: "fake", fetchDaily: () => { n++; return Promise.reject(new RateLimitError("429")); } };
  const store = new MemStore();
  const syms = Array.from({ length: 10 }, (_, i) => sym(i + 1, `S${i}.OL`));
  const r = await runPriceFetch(syms, src, store, { ...fast, concurrency: 1 });
  assertEquals(r.halted_by_rate_limit, true);
  assert(n <= 3, `forventet få kall, fikk ${n}`);
  assert(r.remaining >= 7);
  assert([...store.err.values()].every((e) => !e.deactivate));
});

Deno.test("runPriceFetch: tidsbudsjett stopper og rapporterer remaining; eldst oppdatert først", async () => {
  const order: string[] = [];
  const src: PriceSource = { id: "fake", fetchDaily: async (s) => { order.push(s); await new Promise((r) => setTimeout(r, 30)); return { symbol: s, currency: "NOK", bars: [bar("2026-12-01")] }; } };
  const store = new MemStore();
  const syms = [sym(1, "NEW.OL", { last_ok_at: "2026-12-03T00:00:00Z" }), sym(2, "OLD.OL", { last_ok_at: "2026-11-01T00:00:00Z" }), sym(3, "NEVER.OL"), sym(4, "MID.OL", { last_ok_at: "2026-11-20T00:00:00Z" })];
  const r = await runPriceFetch(syms, src, store, { ...fast, concurrency: 1, budgetMs: 50 });
  assertEquals(order[0], "NEVER.OL");
  assertEquals(order[1], "OLD.OL");
  assert(r.out_of_time);
  assert(r.remaining >= 1);
  assertEquals(r.processed + r.remaining, 4);
});

// ---- Mot ekte Yahoo (nettverk). Kjør med LIVE=1 ----
const live = !!Deno.env.get("LIVE");
Deno.test({ name: "LIVE Yahoo: EQNR.OL 1y gir ~250 gyldige dager, NOK, stigende datoer, ingen null close", ignore: !live, async fn() {
  const s = await new YahooSource().fetchDaily("EQNR.OL", { from: null });
  console.log(`EQNR.OL: ${s.bars.length} dager, ${s.bars[0].date} .. ${s.bars.at(-1)!.date}, valuta ${s.currency}`);
  assert(s.bars.length > 230 && s.bars.length < 262);
  assertEquals(s.currency, "NOK");
  for (let i = 1; i < s.bars.length; i++) assert(s.bars[i].date > s.bars[i - 1].date);
  assert(s.bars.every((b) => b.close > 0));
} });
Deno.test({ name: "LIVE Yahoo: inkrementell henting (from) gir kun nyere dager", ignore: !live, async fn() {
  const from = addDays(new Date().toISOString().slice(0, 10), -12);
  const s = await new YahooSource().fetchDaily("AKER.OL", { from });
  console.log(`AKER.OL fra ${from}: ${s.bars.length} dager`);
  assert(s.bars.length >= 5 && s.bars.length <= 10);
  assert(s.bars[0].date >= from);
} });
Deno.test({ name: "LIVE Yahoo: ukjent symbol -> NotFoundError", ignore: !live, async fn() {
  let thrown: unknown;
  try { await new YahooSource().fetchDaily("NGS.OL", { from: null }); } catch (e) { thrown = e; }
  assert(thrown instanceof NotFoundError, String(thrown));
} });
Deno.test({ name: "LIVE ende-til-ende (minne-lager): AKER, EQNR, NAS, MOWI, VAR, HBC, MAS, INDCT, NGS(404)", ignore: !live, async fn() {
  const names = ["AKER", "EQNR", "NAS", "MOWI", "VAR", "HBC", "MAS", "INDCT", "NGS"];
  const store = new MemStore();
  const r = await runPriceFetch(names.map((n, i) => sym(i + 1, `${n}.OL`, { source: "yahoo" })), new YahooSource(), store, { pauseMs: 300 });
  console.log(JSON.stringify({ ...r, dry_sample: undefined }));
  for (const [i, n] of names.entries()) console.log(n, store.rows.get(i + 1)?.size ?? 0, store.err.get(i + 1)?.error ?? "ok");
  assertEquals(r.succeeded, 8);
  assertEquals(r.failed, 1);
  assertEquals(r.errors[0].symbol, "NGS.OL");
} });
