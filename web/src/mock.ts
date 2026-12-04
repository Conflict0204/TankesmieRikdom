// DEV-MOCK: Syntetiske data for å se UI-et lokalt når views ikke finnes ennå.
// Lastes kun via dynamisk import fra api.ts når import.meta.env.DEV && VITE_MOCK=1. Aldri med i produksjonsbygg.
// Alle selskaper, personer og tall her er oppdiktede.
import type { Api } from "./api";
import type {
  Activity, IngestRun, Issuer, IssuerSummary, Message, PricePoint, PriceSymbol, RoleClass, ScoreItem,
  TradePerformance, TradeSignal, TradeType,
} from "./types";

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261204);
const pick = <T,>(a: T[]) => a[Math.floor(rand() * a.length)];

const DAY = 86_400_000;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const dateOf = (ms: number) => iso(ms).slice(0, 10);
const scenario = (import.meta.env.VITE_MOCK_SCENARIO as string | undefined) ?? "";

const ISSUERS: Issuer[] = [
  { issuer_id: 1, sign: "NORD", name: "Nordlys Energi ASA" },
  { issuer_id: 2, sign: "FJRD", name: "Fjordtech ASA" },
  { issuer_id: 3, sign: "HAVB", name: "Havbruk Invest ASA" },
  { issuer_id: 4, sign: "TOLL", name: "Tollvik Shipping ASA" },
  { issuer_id: 5, sign: "BERG", name: "Bergmark Industrier ASA" },
  { issuer_id: 6, sign: "SKOG", name: "Skogfond Eiendom ASA" },
  { issuer_id: 7, sign: "KYST", name: "Kystbank ASA" },
  { issuer_id: 8, sign: "VIND", name: "Vindkraft Norden ASA" },
  { issuer_id: 9, sign: "MALM", name: "Malmfelt Mining ASA" },
  { issuer_id: 10, sign: "LYSE", name: "Lysfjord Software ASA" },
  { issuer_id: 11, sign: "ROGA", name: "Rogaland Offshore ASA" },
  { issuer_id: 12, sign: "TIND", name: "Tindeveien Retail ASA" },
];
const PEOPLE: [string, string, RoleClass][] = [
  ["Kari Nordmann", "Administrerende direktør", "ceo"],
  ["Ola Hansen", "Finansdirektør", "cfo"],
  ["Silje Berg", "Styreleder", "board"],
  ["Per Larsen", "Styremedlem", "board"],
  ["Marte Dahl", "Direktør forretningsutvikling", "other_exec"],
  ["Jon Eriksen", "Teknologidirektør", "other_exec"],
  ["Ingrid Vik", "Styremedlem", "board"],
];
const PRICED = new Set([1, 2, 3, 4, 5, 6, 7, 8, 10]); // 9, 11, 12 mangler kurs (tomtilstand)

// ---- Handler ----
interface RawTrade {
  id: number; issuer: Issuer; person: [string, string, RoleClass]; type: TradeType; open: boolean;
  tradeMs: number; pubMs: number; cur: string; qty: number; price: number; conf: "high" | "medium" | "low"; src: "form" | "body";
  holdingsKnown: boolean; related: string | null; assoc: boolean;
}
const raw: RawTrade[] = [];
let tid = 1;
function addTrade(p: Partial<RawTrade> & { issuer: Issuer; daysAgo: number }) {
  const person = p.person ?? pick(PEOPLE);
  const tradeMs = NOW - p.daysAgo * DAY;
  const pubMs = Math.min(NOW - 600_000, tradeMs + Math.floor(rand() * 2) * DAY + 4 * 3_600_000);
  const price = p.price ?? Math.round((20 + rand() * 180) * 100) / 100;
  raw.push({
    id: tid++, type: "buy", open: true, cur: "NOK", qty: p.qty ?? Math.round(500 + rand() * 40_000),
    conf: rand() < 0.75 ? "high" : "medium", src: rand() < 0.7 ? "form" : "body",
    holdingsKnown: rand() < 0.4, related: null, assoc: false, ...p, person, tradeMs, pubMs, price,
  } as RawTrade);
}
// Hånd-seedede klyngekjøp (sterke signaler)
const [NORD, FJRD, HAVB, TOLL, BERG, SKOG, KYST, , MALM, , ROGA] = ISSUERS;
addTrade({ issuer: NORD, daysAgo: 6, person: PEOPLE[0], qty: 40_000, price: 52.4, holdingsKnown: true, conf: "high", src: "form" });
addTrade({ issuer: NORD, daysAgo: 5, person: PEOPLE[1], qty: 25_000, price: 52.9, conf: "high", src: "form" });
addTrade({ issuer: NORD, daysAgo: 3, person: PEOPLE[2], qty: 12_000, price: 53.1, conf: "medium", src: "body", related: "Berg Invest AS", assoc: true });
addTrade({ issuer: FJRD, daysAgo: 12, person: PEOPLE[0], qty: 15_000, price: 148.0, conf: "high", src: "form" });
addTrade({ issuer: FJRD, daysAgo: 10, person: PEOPLE[3], qty: 3_000, price: 149.5, conf: "high", src: "form" });
addTrade({ issuer: HAVB, daysAgo: 2, person: PEOPLE[0], qty: 3_000, price: 310, conf: "high", src: "form" });
addTrade({ issuer: HAVB, daysAgo: 9, person: PEOPLE[4], type: "sell", qty: 1_500, price: 305, conf: "high", src: "form" });
addTrade({ issuer: TOLL, daysAgo: 1, person: PEOPLE[1], qty: 8_000, price: 91.2, cur: "USD", conf: "medium", src: "body" });
addTrade({ issuer: BERG, daysAgo: 20, person: PEOPLE[5], type: "exercise", open: false, qty: 5_000, price: 12, conf: "high", src: "form" });
addTrade({ issuer: SKOG, daysAgo: 14, person: PEOPLE[6], qty: 900, price: 38, conf: "low", src: "body" });
addTrade({ issuer: KYST, daysAgo: 4, person: PEOPLE[0], type: "allocation", open: false, qty: 2_500, price: 0, conf: "high", src: "form" });
addTrade({ issuer: ROGA, daysAgo: 8, person: PEOPLE[2], qty: 60_000, price: 14.2, conf: "high", src: "form" });
addTrade({ issuer: MALM, daysAgo: 16, person: PEOPLE[1], qty: 30_000, price: 8.1, cur: "SEK", conf: "medium", src: "form" });
for (let i = 0; i < 70; i++) {
  const t = rand();
  const type: TradeType = t < 0.5 ? "buy" : t < 0.72 ? "sell" : pick<TradeType>(["subscription", "allocation", "exercise", "gift", "other", "unknown"]);
  addTrade({
    issuer: pick(ISSUERS), daysAgo: Math.floor(rand() * 200), type,
    open: (type === "buy" || type === "sell") && rand() < 0.88,
    cur: rand() < 0.85 ? "NOK" : pick(["EUR", "USD", "SEK", "DKK"]),
  });
}
raw.sort((a, b) => a.pubMs - b.pubMs);

const tradeSignals: TradeSignal[] = raw.map((r, idx) => {
  const total = r.type === "allocation" ? null : Math.round(r.qty * r.price);
  const nok = r.cur === "NOK" ? total : null;
  const prior = raw.filter((o) => o.issuer.issuer_id === r.issuer.issuer_id && o.pubMs <= r.pubMs && o.pubMs > r.pubMs - 30 * DAY);
  const buyers = new Set(prior.filter((o) => o.type === "buy" && o.open).map((o) => o.person[0]));
  const sells = prior.filter((o) => o.type === "sell" && o.open).length;
  const isBuy = r.type === "buy" && r.open;
  let score: number | null = null;
  let breakdown: ScoreItem[] | null = null;
  if (isBuy) {
    breakdown = [
      { key: "role", label: "CEO/CFO kjøper", points: r.person[2] === "ceo" || r.person[2] === "cfo" ? 25 : 0, known: r.person[2] !== "unknown" },
      { key: "size", label: "Beløp over 1 mill. NOK", points: nok != null && nok > 1_000_000 ? 20 : 0, known: nok != null },
      { key: "holdings", label: "Beholdning økt over 25 %", points: r.holdingsKnown && r.qty > 20_000 ? 15 : 0, known: r.holdingsKnown },
      { key: "cluster", label: "Minst 2 ulike innsidere kjøpte siste 30 dager", points: buyers.size >= 2 ? 25 : 0, known: true },
      { key: "open", label: "Bekreftet ordinært markedskjøp", points: 15, known: true },
      { key: "sells", label: "Innsidesalg i samme selskap siste 30 dager", points: sells > 0 ? -25 : 0, known: true },
    ];
    score = Math.max(0, Math.min(100, breakdown.reduce((s, b) => s + b.points, 0)));
  }
  return {
    trade_id: r.id, message_id: 1000 + idx, issuer_id: r.issuer.issuer_id, issuer_sign: r.issuer.sign, issuer_name: r.issuer.name,
    insider_name: r.assoc ? r.person[0] : r.person[0], insider_role: r.person[1], role_class: r.person[2],
    related_entity: r.related, is_closely_associated: r.assoc, trade_type: r.type, is_open_market: r.open,
    quantity: r.qty, price: r.type === "allocation" ? null : r.price, currency: r.cur, total_amount: total, total_amount_nok: nok,
    trade_date: dateOf(r.tradeMs), published_at: iso(r.pubMs), url: `https://newsweb.oslobors.no/message/${1000 + idx}`,
    confidence: r.conf, source: r.src, score, score_breakdown: breakdown,
    qualifies: isBuy && (r.conf === "high" || r.conf === "medium"), cluster_buyers_30d: buyers.size, sells_30d: sells,
  };
});

// ---- Meldinger ----
const messages: Message[] = tradeSignals.map((t) => ({
  message_id: t.message_id, issuer_id: t.issuer_id, issuer_sign: t.issuer_sign, issuer_name: t.issuer_name,
  title: `Innsidehandel – ${t.insider_name}`, published_at: t.published_at, num_attachments: 1, is_correction: false,
  direction_guess: t.trade_type === "buy" ? "buy" : t.trade_type === "sell" ? "sell" : "unclear", url: t.url,
  parse_status: "parsed", parse_error: null,
}));
const odd = [
  ["Meldepliktig handel – tildeling av aksjer (ikke parset)", "no_trades", "buy", null],
  ["Primærinnsider: endring i beholdning", "no_trades", "unclear", null],
  ["Korreksjon: Mandatory notification of trade", "failed", "sell", "PDF-vedlegg kunne ikke leses (kryptert)"],
  ["Mandatory notification of trade of primary insiders", "pending", "buy", null],
  ["Meldepliktig handel – opsjonsprogram", "no_trades", "unclear", null],
  ["Innsidehandel – kjøp av aksjer", "failed", "buy", "Fant ikke beløp i skjema"],
] as const;
for (let i = 0; i < 12; i++) {
  const o = odd[i % odd.length];
  const iss = pick(ISSUERS);
  messages.push({
    message_id: 5000 + i, issuer_id: iss.issuer_id, issuer_sign: iss.sign, issuer_name: iss.name, title: o[0],
    published_at: iso(NOW - (i * 2.3 + 0.2) * DAY), num_attachments: i % 2, is_correction: o[0].startsWith("Korreksjon"),
    direction_guess: o[2], url: `https://newsweb.oslobors.no/message/${5000 + i}`, parse_status: o[1], parse_error: o[3],
  });
}

// ---- Kurser ----
const prices = new Map<number, PricePoint[]>();
for (const iss of ISSUERS) {
  if (!PRICED.has(iss.issuer_id)) continue;
  const r2 = rng(iss.issuer_id * 99);
  const pts: PricePoint[] = [];
  const base = tradeSignals.find((t) => t.issuer_id === iss.issuer_id && t.price)?.price ?? 50;
  let p = base * (0.8 + r2() * 0.3);
  for (let d = 420; d >= 0; d--) {
    const ms = NOW - d * DAY;
    const wd = new Date(ms).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const open = p * (1 + (r2() - 0.5) * 0.01);
    p = p * (1 + (r2() - 0.47) * 0.025);
    pts.push({ trade_date: dateOf(ms), open: Math.round(open * 100) / 100, close: Math.round(p * 100) / 100 });
  }
  prices.set(iss.issuer_id, pts);
}

const performance: TradePerformance[] = [];
for (const t of tradeSignals) {
  if (!t.qualifies || !t.issuer_id) continue;
  const pts = prices.get(t.issuer_id);
  if (!pts) continue;
  const pubDay = t.published_at.slice(0, 10);
  const ei = pts.findIndex((x) => x.trade_date > pubDay);
  if (ei < 0) continue;
  const entry = pts[ei].open ?? pts[ei].close;
  const at = (n: number) => (pts[ei + n] ? pts[ei + n].close / entry - 1 : null);
  const last = pts[pts.length - 1];
  performance.push({
    trade_id: t.trade_id, issuer_id: t.issuer_id, entry_date: pts[ei].trade_date, entry_price: entry,
    last_date: last.trade_date, last_price: last.close, ret_to_date: last.close / entry - 1,
    ret_5d: at(5), ret_20d: at(20), ret_60d: at(60), n_days: pts.length - 1 - ei,
  });
}

const summaries: IssuerSummary[] = [];
for (const iss of ISSUERS) {
  const ts = tradeSignals.filter((t) => t.issuer_id === iss.issuer_id && Date.parse(t.published_at) > NOW - 365 * DAY);
  if (ts.length === 0) continue;
  const buys = ts.filter((t) => t.qualifies);
  const lastBuy = buys.sort((a, b) => b.published_at.localeCompare(a.published_at))[0];
  const pts = prices.get(iss.issuer_id);
  const perf = lastBuy ? performance.find((p) => p.trade_id === lastBuy.trade_id) : undefined;
  summaries.push({
    issuer_id: iss.issuer_id, sign: iss.sign, name: iss.name,
    max_score_180d: Math.max(0, ...ts.filter((t) => Date.parse(t.published_at) > NOW - 180 * DAY).map((t) => t.score ?? 0)) || null,
    last_buy_date: lastBuy?.trade_date ?? null,
    buyers_30d: new Set(ts.filter((t) => t.is_open_market && t.trade_type === "buy" && Date.parse(t.published_at) > NOW - 30 * DAY).map((t) => t.insider_name)).size,
    sells_30d: ts.filter((t) => t.is_open_market && t.trade_type === "sell" && Date.parse(t.published_at) > NOW - 30 * DAY).length,
    buy_value_90d_nok: ts.filter((t) => t.is_open_market && t.trade_type === "buy" && Date.parse(t.published_at) > NOW - 90 * DAY && t.total_amount_nok != null)
      .reduce((s, t) => s + (t.total_amount_nok ?? 0), 0) || null,
    last_close: pts ? pts[pts.length - 1].close : null, last_close_date: pts ? pts[pts.length - 1].trade_date : null,
    ret_since_last_buy: perf?.ret_to_date ?? null,
  });
}

// ---- Innhentinger ----
const runs: IngestRun[] = Array.from({ length: 20 }, (_, i) => {
  const start = NOW - (i * 10 + 7) * 60_000 - (scenario === "stale" ? 5 * 3_600_000 : 0);
  const failed = scenario === "error" ? i < 3 : i === 7;
  return {
    id: 900 - i, started_at: iso(start), finished_at: failed && scenario === "error" ? null : iso(start + 4_000),
    fetched: failed ? null : 24, inserted: failed ? null : i % 4 === 0 ? 2 : 0,
    error: failed ? "NewsWeb svarte med HTTP 503 (tjenesten utilgjengelig)" : null,
  };
});

const watch = new Set<number>([1, 3, 9]);
const ilikeAny = (q: string, ...v: (string | null)[]) => !q.trim() || v.some((x) => (x ?? "").toLowerCase().includes(q.trim().toLowerCase()));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const mockApi: Api = {
  async latestIngestRuns(limit) { await sleep(60); return runs.slice(0, limit); },
  async lastSuccessfulRun() { return runs.find((r) => !r.error && r.finished_at) ?? null; },
  async keyFigures(sinceIso) {
    const ts = tradeSignals.filter((t) => t.published_at >= sinceIso);
    const k = { messages: messages.filter((m) => m.published_at >= sinceIso).length, trades: ts.length, buys: 0, sells: 0, openMarketBuys: 0, sumBuyNok: 0, sumSellNok: 0, buysWithKnownAmount: 0, sellsWithKnownAmount: 0 };
    for (const t of ts) {
      if (t.trade_type === "buy") { k.buys++; if (t.is_open_market) k.openMarketBuys++; if (t.total_amount_nok != null) { k.sumBuyNok += t.total_amount_nok; k.buysWithKnownAmount++; } }
      if (t.trade_type === "sell") { k.sells++; if (t.total_amount_nok != null) { k.sumSellNok += t.total_amount_nok; k.sellsWithKnownAmount++; } }
    }
    return k;
  },
  async strongSignals(sinceIso, limit) {
    return tradeSignals.filter((t) => t.qualifies && t.published_at >= sinceIso)
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.published_at.localeCompare(a.published_at)).slice(0, limit);
  },
  async clusterBuys() { return summaries.filter((s) => (s.buyers_30d ?? 0) >= 2).sort((a, b) => (b.buyers_30d ?? 0) - (a.buyers_30d ?? 0)); },
  async tradeList(f, page, size) {
    if (f.watchIds && f.watchIds.length === 0) return { rows: [], count: 0 };
    const since = iso(NOW - f.days * DAY);
    let rows = tradeSignals.filter((t) => t.published_at >= since);
    if (f.kind === "buy") rows = rows.filter((t) => t.trade_type === "buy");
    if (f.kind === "sell") rows = rows.filter((t) => t.trade_type === "sell");
    if (f.kind === "other") rows = rows.filter((t) => t.trade_type !== "buy" && t.trade_type !== "sell");
    if (f.openMarketOnly) rows = rows.filter((t) => t.is_open_market);
    if (f.minScore > 0) rows = rows.filter((t) => (t.score ?? -1) >= f.minScore);
    if (f.watchIds) rows = rows.filter((t) => t.issuer_id != null && f.watchIds!.includes(t.issuer_id));
    if (f.currency) rows = rows.filter((t) => t.currency === f.currency);
    rows = rows.filter((t) => ilikeAny(f.q, t.issuer_sign, t.issuer_name, t.insider_name, t.related_entity));
    const byDate = (a: TradeSignal, b: TradeSignal) => b.published_at.localeCompare(a.published_at);
    if (f.sort === "score") rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || byDate(a, b));
    else if (f.sort === "amount") rows.sort((a, b) => (b.total_amount_nok ?? -1) - (a.total_amount_nok ?? -1) || byDate(a, b));
    else rows.sort(byDate);
    await sleep(80);
    return { rows: rows.slice(page * size, page * size + size), count: rows.length };
  },
  async unparsed(f, page, size) {
    const since = iso(NOW - f.days * DAY);
    const rows = messages.filter((m) => m.parse_status !== "parsed" && m.published_at >= since && (f.status === "all" || m.parse_status === f.status)
      && ilikeAny(f.q, m.issuer_sign, m.issuer_name, m.title)).sort((a, b) => b.published_at.localeCompare(a.published_at));
    return { rows: rows.slice(page * size, page * size + size), count: rows.length };
  },
  async messageBody(id) { return `[Mock] Meldingstekst for melding ${id}.\nDette er oppdiktet innhold som bare finnes i utviklingsmodus.`; },
  async searchIssuers(q) { return ISSUERS.filter((i) => ilikeAny(q, i.sign, i.name)).slice(0, 8); },
  async summaries(ids) { return ids ? summaries.filter((s) => ids.includes(s.issuer_id)) : summaries; },
  async issuerTrades(id) { return tradeSignals.filter((t) => t.issuer_id === id).sort((a, b) => b.published_at.localeCompare(a.published_at)); },
  async issuerPerformance(id) { return performance.filter((p) => p.issuer_id === id).sort((a, b) => b.entry_date.localeCompare(a.entry_date)); },
  async issuerPrices(id, since) { return (prices.get(id) ?? []).filter((p) => p.trade_date >= since); },
  async priceSymbol(id): Promise<PriceSymbol | null> {
    const iss = ISSUERS.find((i) => i.issuer_id === id);
    if (!iss) return null;
    if (id === 11) return null;
    if (id === 9) return { issuer_id: id, symbol: `${iss.sign}.OL`, source: "yahoo", active: true, last_ok_at: null, last_error: "Fant ingen kursdata for symbolet (HTTP 404)" };
    if (id === 12) return { issuer_id: id, symbol: `${iss.sign}.OL`, source: "yahoo", active: false, last_ok_at: null, last_error: null };
    return { issuer_id: id, symbol: `${iss.sign}.OL`, source: "yahoo", active: true, last_ok_at: iso(NOW - 3 * 3_600_000), last_error: null };
  },
  async watchTrades(ids, onlyQ) {
    return tradeSignals.filter((t) => t.issuer_id != null && ids.includes(t.issuer_id) && (!onlyQ || t.qualifies) && Date.parse(t.published_at) > NOW - 365 * DAY)
      .sort((a, b) => b.published_at.localeCompare(a.published_at));
  },
  async performanceFor(ids) { return performance.filter((p) => ids.includes(p.issuer_id)).sort((a, b) => b.entry_date.localeCompare(a.entry_date)); },
  async watchActivity(ids): Promise<Activity[]> {
    return ISSUERS.filter((i) => ids.includes(i.issuer_id)).map((i) => {
      const ms = messages.filter((m) => m.issuer_id === i.issuer_id);
      const within = (d: number) => ms.filter((m) => Date.parse(m.published_at) > NOW - d * DAY);
      return {
        ...i, msgs_30d: within(30).length, msgs_90d: within(90).length, msgs_365d: within(365).length,
        buy_guess_90d: within(90).filter((m) => m.direction_guess === "buy").length,
        sell_guess_90d: within(90).filter((m) => m.direction_guess === "sell").length,
        last_message_at: ms.map((m) => m.published_at).sort().pop() ?? null,
      };
    });
  },
  async watchlist() { return [...watch]; },
  async addWatch(id) { watch.add(id); },
  async removeWatch(id) { watch.delete(id); },
  async drift() {
    const count = (s: string) => messages.filter((m) => m.parse_status === s).length;
    return {
      runs, parse: { pending: count("pending"), parsed: count("parsed"), no_trades: count("no_trades"), failed: count("failed") },
      priceDays: [...prices.values()].reduce((s, p) => s + p.length, 0), latestPriceDate: dateOf(NOW),
      symbolsActive: 11, symbolsWithPrices: prices.size, symbolsWithError: 1,
      tradesTotal: tradeSignals.length, messagesTotal: messages.length, parserVersion: "mock-0",
    };
  },
};
