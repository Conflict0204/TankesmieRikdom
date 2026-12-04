import type { Confidence, Direction, ParseStatus, TradeSignal, TradeType } from "./types";

const TZ = "Europe/Oslo";
const dtf = new Intl.DateTimeFormat("nb-NO", { dateStyle: "short", timeStyle: "short", timeZone: TZ });
const df = new Intl.DateTimeFormat("nb-NO", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: TZ });
const dfShort = new Intl.DateTimeFormat("nb-NO", { day: "numeric", month: "short", timeZone: TZ });
const dfMonth = new Intl.DateTimeFormat("nb-NO", { month: "short", year: "2-digit", timeZone: TZ });
const nf0 = new Intl.NumberFormat("nb-NO", { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("nb-NO", { maximumFractionDigits: 2 });
const nf1 = new Intl.NumberFormat("nb-NO", { maximumFractionDigits: 1 });
const pct1 = new Intl.NumberFormat("nb-NO", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero" });

export const DASH = "–";

export const fmtDateTime = (iso: string | null | undefined) => (iso ? dtf.format(new Date(iso)) : DASH);

/** Dato (yyyy-mm-dd eller ISO) i norsk format. Rene datoer tolkes som lokal kalenderdato uten tidssone-forskyvning. */
export function fmtDate(d: string | null | undefined): string {
  if (!d) return DASH;
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const [y, m, day] = d.split("-").map(Number);
    return df.format(new Date(Date.UTC(y, m - 1, day, 12)));
  }
  return df.format(new Date(d));
}
export function fmtDateShort(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  return dfShort.format(new Date(Date.UTC(y, m - 1, day, 12)));
}
export function fmtMonthYear(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  return dfMonth.format(new Date(Date.UTC(y, m - 1, day, 12)));
}

export const fmtInt = (n: number | null | undefined) => (n == null ? DASH : nf0.format(n));
export const fmtNum = (n: number | null | undefined) => (n == null ? DASH : nf2.format(n));

/** Beløp i NOK, kompakt for store tall. */
export function fmtNok(n: number | null | undefined, compact = false): string {
  if (n == null) return DASH;
  const a = Math.abs(n);
  if (compact && a >= 1_000_000) return `${nf1.format(n / 1_000_000)} mill. kr`;
  if (compact && a >= 10_000) return `${nf0.format(n / 1000)} k kr`;
  return `${nf0.format(n)} kr`;
}
export function fmtMoney(n: number | null | undefined, cur: string | null | undefined): string {
  if (n == null) return DASH;
  return `${nf0.format(n)} ${cur ?? ""}`.trim();
}
export const fmtPct = (r: number | null | undefined) =>
  r == null ? DASH : pct1.format(Math.round(r * 1000) / 1000).replace("-", "−");

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return DASH;
  const min = Math.round((now - new Date(iso).getTime()) / 60_000);
  if (min < 1) return "nå nettopp";
  if (min < 60) return `${min} min siden`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} t ${min % 60} min siden`;
  return `${Math.floor(h / 24)} døgn siden`;
}

/** Ukedag i Oslo-tid: 1 = mandag ... 7 = søndag. */
export function osloWeekday(d = new Date()): number {
  const s = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: TZ }).format(d);
  return ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as Record<string, number>)[s] ?? 1;
}

export const dirLabel: Record<Direction, string> = {
  buy: "antatt kjøp",
  sell: "antatt salg",
  unclear: "uklart",
};

export const tradeTypeLabel: Record<TradeType, string> = {
  buy: "Kjøp",
  sell: "Salg",
  subscription: "Tegning",
  allocation: "Tildeling",
  exercise: "Utøvelse",
  gift: "Gave",
  pledge: "Pantsettelse",
  other: "Annet",
  unknown: "Ukjent",
};
export const tradeTypeIcon: Record<TradeType, string> = {
  buy: "▲", sell: "▼", subscription: "◆", allocation: "◆", exercise: "◆", gift: "◆", pledge: "◆", other: "◆", unknown: "?",
};

export const confidenceLabel: Record<Confidence, string> = { high: "høy", medium: "middels", low: "lav" };
export const sourceLabel = { form: "skjema", body: "tekst" } as const;

export const parseStatusLabel: Record<ParseStatus, string> = {
  pending: "Venter på parsing",
  parsed: "Parset",
  no_trades: "Ingen handler funnet",
  failed: "Parsing feilet",
};

/** Beløpstekst: NOK bare når kjent; ellers original valuta (ikke omregnet). */
export function amountText(t: Pick<TradeSignal, "total_amount" | "total_amount_nok" | "currency">): { text: string; nok: boolean } {
  if (t.total_amount_nok != null) return { text: fmtNok(t.total_amount_nok), nok: true };
  if (t.total_amount != null) return { text: fmtMoney(t.total_amount, t.currency), nok: false };
  return { text: DASH, nok: false };
}
