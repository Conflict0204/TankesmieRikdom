// Dataaksess. All lesing går via RLS (anon-nøkkel + innlogget bruker). Ingen service_role i klienten.
// Mock-laget lastes KUN i dev med VITE_MOCK=1 (se isMock). I produksjonsbygg er grenen konstant false og fjernes av bundleren.
import { supabase } from "./supabase";
import type {
  Activity, DriftStats, IngestRun, Issuer, IssuerSummary, KeyFigures, Message, Paged, ParseStatus,
  PricePoint, PriceSymbol, TradeFilters, TradePerformance, TradeSignal, UnparsedFilters,
} from "./types";

export const isMock: boolean = import.meta.env.DEV && import.meta.env.VITE_MOCK === "1";

export interface Api {
  latestIngestRuns(limit: number): Promise<IngestRun[]>;
  lastSuccessfulRun(): Promise<IngestRun | null>;
  keyFigures(sinceIso: string): Promise<KeyFigures>;
  strongSignals(sinceIso: string, limit: number): Promise<TradeSignal[]>;
  clusterBuys(): Promise<IssuerSummary[]>;
  tradeList(f: TradeFilters, page: number, pageSize: number): Promise<Paged<TradeSignal>>;
  unparsed(f: UnparsedFilters, page: number, pageSize: number): Promise<Paged<Message>>;
  messageBody(messageId: number): Promise<string | null>;
  searchIssuers(q: string): Promise<Issuer[]>;
  summaries(ids: number[] | null): Promise<IssuerSummary[]>;
  issuerTrades(issuerId: number): Promise<TradeSignal[]>;
  issuerPerformance(issuerId: number): Promise<TradePerformance[]>;
  issuerPrices(issuerId: number, sinceDate: string): Promise<PricePoint[]>;
  priceSymbol(issuerId: number): Promise<PriceSymbol | null>;
  watchTrades(ids: number[], onlyQualifying: boolean): Promise<TradeSignal[]>;
  performanceFor(ids: number[]): Promise<TradePerformance[]>;
  watchActivity(ids: number[]): Promise<Activity[]>;
  watchlist(): Promise<number[]>;
  addWatch(issuerId: number, email: string | null): Promise<void>;
  removeWatch(issuerId: number): Promise<void>;
  drift(): Promise<DriftStats>;
}

// ---------------------------------------------------------------------------
// Hjelpere
// ---------------------------------------------------------------------------
interface Res<T> { data: T[] | null; error: { message: string } | null; count?: number | null }

function must<T>(r: Res<T>): T[] {
  if (r.error) throw new Error(r.error.message);
  return r.data ?? [];
}

/** Henter alle sider (PostgREST/Supabase begrenser vanligvis til 1000 rader per kall). */
async function pages<T>(make: (from: number, to: number) => PromiseLike<Res<T>>, max = 5000, size = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < max; from += size) {
    const rows = must(await make(from, from + size - 1));
    out.push(...rows);
    if (rows.length < size) break;
  }
  return out;
}

export const daysAgoIso = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
export const daysAgoDate = (d: number) => daysAgoIso(d).slice(0, 10);

/** Fjerner tegn som har betydning i PostgREST-filtre. */
function clean(s: string): string {
  return s.trim().replace(/[%,()*"\\:]/g, " ").replace(/\s+/g, " ").trim();
}

const TRADE_COLS =
  "trade_id,message_id,issuer_id,issuer_sign,issuer_name,insider_name,insider_role,role_class,related_entity," +
  "is_closely_associated,trade_type,is_open_market,quantity,price,currency,total_amount,total_amount_nok," +
  "trade_date,published_at,url,confidence,source,score,score_breakdown,qualifies,cluster_buyers_30d,sells_30d";
const PERF_COLS = "trade_id,issuer_id,entry_date,entry_price,last_date,last_price,ret_to_date,ret_5d,ret_20d,ret_60d,n_days";
const SUMMARY_COLS =
  "issuer_id,sign,name,max_score_180d,last_buy_date,buyers_30d,sells_30d,buy_value_90d_nok,last_close,last_close_date,ret_since_last_buy";
const MSG_COLS = "message_id,issuer_id,issuer_sign,issuer_name,title,published_at,num_attachments,is_correction,direction_guess,url,parse_status,parse_error";

const cast = <T>(x: unknown) => x as T[] | null;

// ---------------------------------------------------------------------------
// Ekte implementasjon (Supabase)
// ---------------------------------------------------------------------------
const real: Api = {
  async latestIngestRuns(limit) {
    const r = await supabase.from("ingest_runs").select("id,started_at,finished_at,fetched,inserted,error")
      .order("started_at", { ascending: false }).limit(limit);
    return must<IngestRun>({ data: cast(r.data), error: r.error });
  },

  async lastSuccessfulRun() {
    const r = await supabase.from("ingest_runs").select("id,started_at,finished_at,fetched,inserted,error")
      .is("error", null).not("finished_at", "is", null)
      .order("finished_at", { ascending: false }).limit(1);
    return must<IngestRun>({ data: cast(r.data), error: r.error })[0] ?? null;
  },

  async keyFigures(sinceIso) {
    const [rows, msgs] = await Promise.all([
      pages<Pick<TradeSignal, "trade_id" | "trade_type" | "is_open_market" | "total_amount_nok">>((from, to) =>
        supabase.from("trade_signals").select("trade_id,trade_type,is_open_market,total_amount_nok")
          .gte("published_at", sinceIso).order("trade_id", { ascending: false }).range(from, to) as unknown as PromiseLike<Res<never>>),
      supabase.from("insider_messages").select("message_id", { count: "exact", head: true }).gte("published_at", sinceIso),
    ]);
    if (msgs.error) throw new Error(msgs.error.message);
    const k: KeyFigures = {
      messages: msgs.count ?? 0, trades: rows.length, buys: 0, sells: 0, openMarketBuys: 0,
      sumBuyNok: 0, sumSellNok: 0, buysWithKnownAmount: 0, sellsWithKnownAmount: 0,
    };
    for (const t of rows) {
      if (t.trade_type === "buy") {
        k.buys++;
        if (t.is_open_market) k.openMarketBuys++;
        if (t.total_amount_nok != null) { k.sumBuyNok += Number(t.total_amount_nok); k.buysWithKnownAmount++; }
      } else if (t.trade_type === "sell") {
        k.sells++;
        if (t.total_amount_nok != null) { k.sumSellNok += Number(t.total_amount_nok); k.sellsWithKnownAmount++; }
      }
    }
    return k;
  },

  async strongSignals(sinceIso, limit) {
    const r = await supabase.from("trade_signals").select(TRADE_COLS)
      .eq("qualifies", true).gte("published_at", sinceIso)
      .order("score", { ascending: false, nullsFirst: false })
      .order("published_at", { ascending: false }).limit(limit);
    return must<TradeSignal>({ data: cast(r.data), error: r.error });
  },

  async clusterBuys() {
    const r = await supabase.from("issuer_signal_summary").select(SUMMARY_COLS)
      .gte("buyers_30d", 2)
      .order("buyers_30d", { ascending: false })
      .order("buy_value_90d_nok", { ascending: false, nullsFirst: false }).limit(50);
    return must<IssuerSummary>({ data: cast(r.data), error: r.error });
  },

  async tradeList(f, page, pageSize) {
    if (f.watchIds && f.watchIds.length === 0) return { rows: [], count: 0 };
    let qb = supabase.from("trade_signals").select(TRADE_COLS, { count: "exact" })
      .gte("published_at", daysAgoIso(f.days));
    if (f.kind === "buy") qb = qb.eq("trade_type", "buy");
    else if (f.kind === "sell") qb = qb.eq("trade_type", "sell");
    else if (f.kind === "other") qb = qb.not("trade_type", "in", "(buy,sell)");
    if (f.openMarketOnly) qb = qb.eq("is_open_market", true);
    if (f.minScore > 0) qb = qb.gte("score", f.minScore);
    if (f.watchIds) qb = qb.in("issuer_id", f.watchIds);
    if (f.currency) qb = qb.eq("currency", f.currency);
    const s = clean(f.q);
    if (s) {
      qb = qb.or(`issuer_sign.ilike."%${s}%",issuer_name.ilike."%${s}%",insider_name.ilike."%${s}%",related_entity.ilike."%${s}%"`);
    }
    if (f.sort === "score") {
      qb = qb.order("score", { ascending: false, nullsFirst: false }).order("published_at", { ascending: false });
    } else if (f.sort === "amount") {
      qb = qb.order("total_amount_nok", { ascending: false, nullsFirst: false }).order("published_at", { ascending: false });
    } else {
      qb = qb.order("published_at", { ascending: false });
    }
    qb = qb.order("trade_id", { ascending: false });
    const r = await qb.range(page * pageSize, page * pageSize + pageSize - 1);
    return { rows: must<TradeSignal>({ data: cast(r.data), error: r.error }), count: r.count ?? null };
  },

  async unparsed(f, page, pageSize) {
    let qb = supabase.from("insider_messages").select(MSG_COLS, { count: "exact" })
      .gte("published_at", daysAgoIso(f.days));
    if (f.status === "all") qb = qb.in("parse_status", ["no_trades", "failed", "pending"]);
    else qb = qb.eq("parse_status", f.status);
    const s = clean(f.q);
    if (s) qb = qb.or(`issuer_sign.ilike."%${s}%",issuer_name.ilike."%${s}%",title.ilike."%${s}%"`);
    qb = qb.order("published_at", { ascending: false }).order("message_id", { ascending: false });
    const r = await qb.range(page * pageSize, page * pageSize + pageSize - 1);
    return { rows: must<Message>({ data: cast(r.data), error: r.error }), count: r.count ?? null };
  },

  async messageBody(messageId) {
    const r = await supabase.from("insider_messages").select("body").eq("message_id", messageId).limit(1);
    const rows = must<{ body: string | null }>({ data: cast(r.data), error: r.error });
    return rows[0]?.body ?? null;
  },

  async searchIssuers(q) {
    const s = clean(q);
    if (s.length < 2) return [];
    const r = await supabase.from("issuers").select("issuer_id,sign,name")
      .or(`sign.ilike."%${s}%",name.ilike."%${s}%"`).order("name").limit(8);
    return must<Issuer>({ data: cast(r.data), error: r.error });
  },

  async summaries(ids) {
    if (ids && ids.length === 0) return [];
    return pages<IssuerSummary>((from, to) => {
      let qb = supabase.from("issuer_signal_summary").select(SUMMARY_COLS);
      if (ids) qb = qb.in("issuer_id", ids);
      return qb.order("issuer_id").range(from, to) as unknown as PromiseLike<Res<never>>;
    }, 3000);
  },

  async issuerTrades(issuerId) {
    return pages<TradeSignal>((from, to) =>
      supabase.from("trade_signals").select(TRADE_COLS).eq("issuer_id", issuerId)
        .order("published_at", { ascending: false }).order("trade_id", { ascending: false })
        .range(from, to) as unknown as PromiseLike<Res<never>>, 3000);
  },

  async issuerPerformance(issuerId) {
    const r = await supabase.from("trade_performance").select(PERF_COLS).eq("issuer_id", issuerId)
      .order("entry_date", { ascending: false }).limit(500);
    return must<TradePerformance>({ data: cast(r.data), error: r.error });
  },

  async issuerPrices(issuerId, sinceDate) {
    return pages<PricePoint>((from, to) =>
      supabase.from("prices").select("trade_date,open,close").eq("issuer_id", issuerId)
        .gte("trade_date", sinceDate).order("trade_date", { ascending: true })
        .range(from, to) as unknown as PromiseLike<Res<never>>, 4000);
  },

  async priceSymbol(issuerId) {
    const r = await supabase.from("price_symbols").select("issuer_id,symbol,source,active,last_ok_at,last_error")
      .eq("issuer_id", issuerId).limit(1);
    return must<PriceSymbol>({ data: cast(r.data), error: r.error })[0] ?? null;
  },

  async watchTrades(ids, onlyQualifying) {
    if (ids.length === 0) return [];
    return pages<TradeSignal>((from, to) => {
      let qb = supabase.from("trade_signals").select(TRADE_COLS).in("issuer_id", ids)
        .gte("published_at", daysAgoIso(365));
      if (onlyQualifying) qb = qb.eq("qualifies", true);
      return qb.order("published_at", { ascending: false }).order("trade_id", { ascending: false })
        .range(from, to) as unknown as PromiseLike<Res<never>>;
    }, 3000);
  },

  async performanceFor(ids) {
    if (ids.length === 0) return [];
    return pages<TradePerformance>((from, to) =>
      supabase.from("trade_performance").select(PERF_COLS).in("issuer_id", ids)
        .order("entry_date", { ascending: false }).order("trade_id", { ascending: false })
        .range(from, to) as unknown as PromiseLike<Res<never>>, 3000);
  },

  async watchActivity(ids) {
    if (ids.length === 0) return [];
    const r = await supabase.from("issuer_activity").select("*").in("issuer_id", ids);
    return must<Activity>({ data: cast(r.data), error: r.error });
  },

  async watchlist() {
    const r = await supabase.from("watchlist").select("issuer_id");
    return must<{ issuer_id: number }>({ data: cast(r.data), error: r.error }).map((x) => x.issuer_id);
  },

  async addWatch(issuerId, email) {
    const { error } = await supabase.from("watchlist").insert({ issuer_id: issuerId, added_by: email });
    if (error) throw new Error(error.message);
  },

  async removeWatch(issuerId) {
    const { error } = await supabase.from("watchlist").delete().eq("issuer_id", issuerId);
    if (error) throw new Error(error.message);
  },

  async drift() {
    const safe = async <T,>(p: PromiseLike<T>): Promise<T | null> => { try { return await p; } catch { return null; } };
    const count = async (qb: PromiseLike<{ count: number | null; error: unknown }>): Promise<number | null> => {
      const r = await safe(qb);
      return r && !r.error ? r.count ?? 0 : null;
    };
    const head = { count: "exact", head: true } as const;
    const statuses: ParseStatus[] = ["pending", "parsed", "no_trades", "failed"];
    const [runs, parseCounts, priceDays, symbolsActive, symbolsOk, symbolsErr, tradesTotal, messagesTotal, latestPrice, latestTrade] =
      await Promise.all([
        real.latestIngestRuns(20),
        Promise.all(statuses.map((s) => count(supabase.from("insider_messages").select("message_id", head).eq("parse_status", s)))),
        count(supabase.from("prices").select("trade_date", head)),
        count(supabase.from("price_symbols").select("issuer_id", head).eq("active", true)),
        count(supabase.from("price_symbols").select("issuer_id", head).not("last_ok_at", "is", null)),
        count(supabase.from("price_symbols").select("issuer_id", head).not("last_error", "is", null)),
        count(supabase.from("insider_trades").select("id", head)),
        count(supabase.from("insider_messages").select("message_id", head)),
        safe(supabase.from("prices").select("trade_date").order("trade_date", { ascending: false }).limit(1)),
        safe(supabase.from("insider_trades").select("parser_version").order("parsed_at", { ascending: false }).limit(1)),
      ]);
    const parse = {} as Record<ParseStatus, number>;
    statuses.forEach((s, i) => { parse[s] = parseCounts[i] ?? 0; });
    const lp = (latestPrice?.data as { trade_date: string }[] | null | undefined)?.[0];
    const lt = (latestTrade?.data as { parser_version: string }[] | null | undefined)?.[0];
    return {
      runs, parse, priceDays, latestPriceDate: lp?.trade_date ?? null,
      symbolsActive, symbolsWithPrices: symbolsOk, symbolsWithError: symbolsErr,
      tradesTotal, messagesTotal, parserVersion: lt?.parser_version ?? null,
    };
  },
};

// ---------------------------------------------------------------------------
// Mock (kun dev + VITE_MOCK=1). Ligger i egen chunk som aldri refereres i produksjonsbygg.
// ---------------------------------------------------------------------------
let mockPromise: Promise<Api> | null = null;
function loadMock(): Promise<Api> {
  if (import.meta.env.DEV && import.meta.env.VITE_MOCK === "1") {
    mockPromise ??= import("./mock").then((m) => m.mockApi);
    return mockPromise;
  }
  return Promise.reject(new Error("Mock er ikke tilgjengelig."));
}

/** Proxy som sender hvert kall til mock når isMock, ellers til ekte Supabase-implementasjon. */
export const api: Api = new Proxy(real, {
  get(target, prop: string) {
    if (isMock) {
      return async (...args: unknown[]) => {
        const m = await loadMock();
        return (m as unknown as Record<string, (...a: unknown[]) => unknown>)[prop](...args);
      };
    }
    return (target as unknown as Record<string, unknown>)[prop];
  },
});
