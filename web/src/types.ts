// Typer etter docs/contract.md (datakontrakt InnsideRadar v2). Ikke legg til felter som ikke finnes i kontrakten.

export type Direction = "buy" | "sell" | "unclear";

export type TradeType =
  | "buy" | "sell" | "subscription" | "allocation" | "exercise" | "gift" | "pledge" | "other" | "unknown";
export type RoleClass = "ceo" | "cfo" | "board" | "other_exec" | "other" | "unknown";
export type Confidence = "high" | "medium" | "low";
export type TradeSource = "form" | "body";
export type ParseStatus = "pending" | "parsed" | "no_trades" | "failed";

/** Tabell insider_messages (kolonnene appen bruker). */
export interface Message {
  message_id: number;
  issuer_id: number | null;
  issuer_sign: string | null;
  issuer_name: string | null;
  title: string;
  published_at: string;
  num_attachments: number;
  is_correction: boolean;
  body?: string | null;
  direction_guess: Direction | null;
  url: string;
  parse_status: ParseStatus;
  parse_error: string | null;
}

export interface Issuer {
  issuer_id: number;
  sign: string | null;
  name: string;
}

/** View issuer_activity (fra grunnskjemaet). */
export interface Activity extends Issuer {
  msgs_30d: number;
  msgs_90d: number;
  msgs_365d: number;
  buy_guess_90d: number;
  sell_guess_90d: number;
  last_message_at: string | null;
}

/** Tabell ingest_runs. */
export interface IngestRun {
  id: number;
  started_at: string;
  finished_at: string | null;
  fetched: number | null;
  inserted: number | null;
  error: string | null;
}

export interface ScoreItem {
  key: string;
  label: string;
  points: number;
  known: boolean;
}

/** View trade_signals: én rad per handel i insider_trades. */
export interface TradeSignal {
  trade_id: number;
  message_id: number;
  issuer_id: number | null;
  issuer_sign: string | null;
  issuer_name: string | null;
  insider_name: string | null;
  insider_role: string | null;
  role_class: RoleClass | null;
  related_entity: string | null;
  is_closely_associated: boolean;
  trade_type: TradeType;
  is_open_market: boolean;
  quantity: number | null;
  price: number | null;
  currency: string | null;
  total_amount: number | null;
  /** = total_amount når currency = 'NOK', ellers NULL (ukjent, ingen valutaomregning i v1). */
  total_amount_nok: number | null;
  trade_date: string | null;
  published_at: string;
  url: string;
  confidence: Confidence;
  source: TradeSource;
  /** NULL hvis handelen ikke er et ordinært markedskjøp. */
  score: number | null;
  score_breakdown: ScoreItem[] | null;
  qualifies: boolean;
  cluster_buyers_30d: number | null;
  sells_30d: number | null;
}

/** View trade_performance: én rad per qualifying kjøp med kursdekning. Avkastning som desimaltall (0.05 = +5 %). */
export interface TradePerformance {
  trade_id: number;
  issuer_id: number;
  entry_date: string;
  entry_price: number | null;
  last_date: string | null;
  last_price: number | null;
  ret_to_date: number | null;
  ret_5d: number | null;
  ret_20d: number | null;
  ret_60d: number | null;
  n_days: number | null;
}

/** View issuer_signal_summary: én rad per issuer med minst én handel siste 365 dager. */
export interface IssuerSummary {
  issuer_id: number;
  sign: string | null;
  name: string;
  max_score_180d: number | null;
  last_buy_date: string | null;
  buyers_30d: number | null;
  sells_30d: number | null;
  buy_value_90d_nok: number | null;
  last_close: number | null;
  last_close_date: string | null;
  ret_since_last_buy: number | null;
}

/** Tabell prices. */
export interface PricePoint {
  trade_date: string;
  open: number | null;
  close: number;
}

/** Tabell price_symbols. */
export interface PriceSymbol {
  issuer_id: number;
  symbol: string;
  source: string;
  active: boolean;
  last_ok_at: string | null;
  last_error: string | null;
}

// ---- Avledede typer i klienten ----

export interface KeyFigures {
  messages: number;
  trades: number;
  buys: number;
  sells: number;
  openMarketBuys: number;
  sumBuyNok: number;
  sumSellNok: number;
  buysWithKnownAmount: number;
  sellsWithKnownAmount: number;
}

export type TradeKindFilter = "all" | "buy" | "sell" | "other";
export type TradeSort = "date" | "score" | "amount";

export interface TradeFilters {
  q: string;
  days: number;
  kind: TradeKindFilter;
  openMarketOnly: boolean;
  minScore: number;
  watchIds: number[] | null; // null = ikke filtrer på mine aksjer
  currency: string;
  sort: TradeSort;
}

export interface UnparsedFilters {
  q: string;
  days: number;
  status: "all" | "no_trades" | "failed" | "pending";
}

export interface Paged<T> {
  rows: T[];
  count: number | null;
}

export interface DriftStats {
  runs: IngestRun[];
  parse: Record<ParseStatus, number>;
  priceDays: number | null;
  latestPriceDate: string | null;
  symbolsActive: number | null;
  symbolsWithPrices: number | null;
  symbolsWithError: number | null;
  tradesTotal: number | null;
  messagesTotal: number | null;
  parserVersion: string | null;
}
