// Ren, deterministisk parser for innsidehandler (Oslo Børs NewsWeb, kategori 1102).
// Ingen nettverk og ingen Deno-spesifikke API-er: modulen kjører likt under Deno (Edge Function, `deno test`) og Node.
//
// Kilder, i prioritert rekkefølge (se parseMessage):
//   1. KRT-1500 (Finanstilsynets skjema, PDF)          -> source='form', confidence normalt 'high'
//   2. MAR-vedlegg (ESMA-malen «Details of the person discharging...», PDF fra selskapet)
//                                                       -> source='form', maks 'medium' (høyt kun hvis meldingsteksten bekrefter)
//   3. Meldingsteksten (body)                          -> source='body', maks 'medium', ellers 'low'
//
// Prinsipp: ukjent = null (aldri 0, aldri gjetting). `evidence` viser feltene parseren bygde på.

export const PARSER_VERSION = "krt1500-1";
export const ANNEX_PARSER_VERSION = "mar-annex-1";
export const BODY_PARSER_VERSION = "body-1";

export type TradeType =
  | "buy" | "sell" | "subscription" | "allocation" | "exercise" | "gift" | "pledge" | "other" | "unknown";
export type RoleClass = "ceo" | "cfo" | "board" | "other_exec" | "other" | "unknown";
export type Confidence = "high" | "medium" | "low";

/** Samsvarer med kolonnene i public.insider_trades (uten message_id, issuer_id, id, parsed_at). */
export interface ParsedTrade {
  seq: number;
  insider_name: string | null;
  insider_role: string | null;
  role_class: RoleClass;
  related_entity: string | null;
  is_closely_associated: boolean;
  trade_type: TradeType;
  is_open_market: boolean;
  option_program: boolean | null;
  instrument: string | null;
  isin: string | null;
  currency: string | null;
  price: number | null;
  quantity: number | null;
  total_amount: number | null;
  holdings_after: number | null;
  trade_date: string | null; // ISO yyyy-mm-dd
  venue: string | null;
  source: "form" | "body";
  confidence: Confidence;
  parser_version: string;
  evidence: string | null;
}

export interface FormMeta {
  is_correction: boolean;
  sent_date: string | null;
  issuer_name: string | null;
  language: "no" | "en";
  /** Fri tekst fra 2.11 Kommentar (felles for alle transaksjoner i skjemaet). */
  comment: string | null;
}

export interface KrtParseResult {
  trades: ParsedTrade[];
  forms: FormMeta[];
}

// ---------------------------------------------------------------------------
// Tekstnormalisering og tall/datoer
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  januar: 1, january: 1, jan: 1, februar: 2, february: 2, feb: 2, mars: 3, march: 3, mar: 3,
  april: 4, apr: 4, mai: 5, may: 5, juni: 6, june: 6, jun: 6, juli: 7, july: 7, jul: 7,
  august: 8, aug: 8, september: 9, sep: 9, sept: 9, oktober: 10, october: 10, okt: 10, oct: 10,
  november: 11, nov: 11, desember: 12, december: 12, des: 12, dec: 12,
};

/** Fjerner NBSP/smale mellomrom, nullbreddetegn og formfeed, trimmer linjer, dropper tomme linjer. */
export function normalizeLines(raw: string): string[] {
  const s = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\f\v]/g, "\n")
    .replace(/[  -   　]/g, " ")
    .replace(/[​-‍⁠﻿­]/g, "");
  const out: string[] = [];
  for (const l of s.split("\n")) {
    const t = l.replace(/[ \t]+/g, " ").trim();
    if (!t) continue;
    // unpdf gir av og til samme verdilinje to ganger etter hverandre (skjemafelt + tekst).
    if (out.length && out[out.length - 1] === t && !isLabelLine(t)) continue;
    out.push(t);
  }
  return out;
}

const pad = (n: number) => String(n).padStart(2, "0");

function validDate(y: number, m: number, d: number): string | null {
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * Tolker tall. style='no': komma er alltid desimal (KRT-1500).
 * style='auto' (fritekst): enkelt skilletegn med nøyaktig 3 sifre etter og kind='qty' leses som tusenskille.
 * Returnerer null ved alt som ikke er et rent tall.
 */
export function parseAmount(raw: string | null | undefined, kind: "qty" | "price" | "sum", style: "no" | "auto" = "auto"): number | null {
  if (raw == null) return null;
  let t = String(raw).replace(/[\s  ']/g, "");
  t = t.replace(/^(?:NOK|SEK|EUR|USD|DKK|GBP|CAD|kr\.?)/i, "").replace(/(?:NOK|SEK|EUR|USD|DKK|GBP|CAD|kr\.?)$/i, "");
  if (!/^\d[\d.,]*$/.test(t)) return null;
  const hasDot = t.includes("."), hasComma = t.includes(",");
  let norm: string;
  if (hasDot && hasComma) {
    const dec = t.lastIndexOf(",") > t.lastIndexOf(".") ? "," : ".";
    const thou = dec === "," ? "." : ",";
    norm = t.split(thou).join("").replace(dec, ".");
  } else if (hasComma) {
    const parts = t.split(",");
    if (parts.length > 2) norm = parts.join("");
    else if (style === "auto" && kind === "qty" && /^\d{1,3},\d{3}$/.test(t)) norm = parts.join("");
    else norm = parts[0] + "." + parts[1];
  } else if (hasDot) {
    const parts = t.split(".");
    if (parts.length > 2) norm = parts.join("");
    else if (kind === "qty" && /^\d{1,3}\.\d{3}$/.test(t)) norm = parts.join("");
    else norm = t;
  } else norm = t;
  if (!/^\d+(\.\d+)?$/.test(norm)) return null;
  const n = Number(norm);
  return Number.isFinite(n) ? n : null;
}

/** dd.mm.yyyy, dd/mm/yyyy, yyyy-mm-dd og «4 desember 2026». `slash`: tolkning av xx/xx/yyyy. */
export function parseDateAny(raw: string | null | undefined, slash: "dmy" | "mdy" = "dmy"): string | null {
  if (!raw) return null;
  const s = String(raw).replace(/ /g, " ").trim();
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = s.match(/(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})/);
  if (m) return validDate(+m[3], +m[2], +m[1]);
  m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) {
    const a = +m[1], b = +m[2], y = +m[3];
    if (slash === "mdy") return validDate(y, a, b) ?? validDate(y, b, a);
    return validDate(y, b, a) ?? validDate(y, a, b);
  }
  m = s.match(/(\d{1,2})\.?\s+(?:of\s+)?([A-Za-zæøåÆØÅ]{3,9})\.?,?\s+(\d{4})/);
  if (m && MONTHS[m[2].toLowerCase()]) return validDate(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
  m = s.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/);
  if (m && MONTHS[m[1].toLowerCase()]) return validDate(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
  return null;
}

const clean = (s: string | null | undefined): string | null => {
  if (s == null) return null;
  const t = s.replace(/\s+/g, " ").trim();
  if (!t || EMPTY_VALUE_RE.test(t)) return null;
  return t;
};

// «Du har ikke lagt inn informasjon her» / «You have not entered any information here» / N/A osv.
const EMPTY_VALUE_RE =
  /^(?:du har ikkje lagt inn|du har ikke lagt inn|you have not entered|ingen|none|n\/a|na|-|–|—|\.|null)(?:\b.*)?$/i;

// ---------------------------------------------------------------------------
// Rolle og transaksjonstype
// ---------------------------------------------------------------------------

export function classifyRole(role: string | null | undefined): RoleClass {
  const r = (role ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!r || EMPTY_VALUE_RE.test(r)) return "unknown";
  const ceoRe = /\b(ceo|chief executive(?: officer)?|adm\.? ?direkt[øo]r|adm\.? ?dir\.?(?= |$)|administrerende direkt[øo]r|konsernsjef|daglig leder|managing director|toppsjef)(?![a-zæøå])/;
  const cfoRe = /\b(cfo|chief financial(?: officer)?|finansdirekt[øo]r|[øo]konomidirekt[øo]r)(?![a-zæøå])/;
  // «Deputy CEO»/«assisterende direktør» er ikke selskapets CEO/CFO
  const deputyTop = /\b(deputy|assisterende|stedfortredende|vice)\s+(?:ceo|cfo|chief|adm|administrerende|konsernsjef|finans)/;
  if (!deputyTop.test(r)) {
    if (ceoRe.test(r)) return "ceo";
    if (cfoRe.test(r)) return "cfo";
  }
  if (/\bobservat[øo]r/.test(r)) return "other";
  const boardRe = /\b(styreleder|styremedlem|styre medlem|styrerepresentant|varamedlem|nestleder|board member|board director|board representative|board chair\w*|member of the board|chair(?:man|woman|person)?|vice[- ]?chair\w*|deputy chair\w*|styret)(?![a-zæøå])/;
  if (boardRe.test(r)) return "board";
  // «Director» alene (evt. non-executive/independent/employee/alternate) er styremedlem; «Director of X» er ledelse.
  if (/^(?:non[- ]?executive |independent |alternate |employee )?directors?$/.test(r)) return "board";
  const execRe = /(direkt[øo]r|director|sjef|advokat|leder\b|\b(?:evp|svp|vp|ceo|cfo|head of|chief|coo|cto|cio|cmo|cro|cco|clo|chro|cbdo|president|manager|controller|general counsel|executive|officer|konsern))/;
  if (execRe.test(r)) return "other_exec";
  return "other";
}

/** Mapper KRT-1500 «Transaksjonstype» (+ beskrivelse ved «Annen transaksjonstype») til kontraktens trade_type. */
export function mapTradeType(typeText: string | null | undefined, desc?: string | null): TradeType {
  const t = (typeText ?? "").toLowerCase().trim();
  const d = (desc ?? "").toLowerCase();
  const byWords = (s: string): TradeType | null => {
    if (!s) return null;
    if (/aksjeopsjon|share option|opsjon|option/.test(s) && /avhend|dispos|exchange|bytte|sale|salg/.test(s)) return "other";
    if (/pants|pledge|security interest/.test(s)) return "pledge";
    if (/\bgave\b|\bgift\b|donation|donasjon/.test(s)) return "gift";
    if (/ut[øo]ve?l|ut[øo]ving|exercise/.test(s)) return "exercise";
    if (/tegning|tegnet|subscri/.test(s)) return "subscription";
    if (/tildel|allocat|award|grant|bonus/.test(s)) return "allocation";
    if (/^kj[øo]p|\bkj[øo]p\b|purchase|\bbuy\b|acquisition|erverv|acquir/.test(s)) return "buy";
    if (/^salg|\bsalg\b|\bsale\b|\bsell\b|avhend|dispos|\bsold\b/.test(s)) return "sell";
    if (/utl[åa]n|\bl[åa]n\b|lending|loan|overf[øo]r|transfer|tingsinnskudd|merger|fusjon|konkurs/.test(s)) return "other";
    return null;
  };
  if (!t) return "unknown";
  if (/annen|annan|other/.test(t) && /transaksjon|transaction/.test(t)) {
    return byWords(d) ?? "other";
  }
  return byWords(t) ?? "other";
}

// ---------------------------------------------------------------------------
// KRT-1500
// ---------------------------------------------------------------------------

const KRT_KEYS = new Set([
  "1.1", "1.2", "1.2.1", "1.2.2", "1.3", "1.3.1", "1.4", "1.4.1", "1.4.2", "1.4.3", "1.4.4", "1.5", "1.5.1", "1.5.2", "1.6", "1.6.1",
  "1.6.1.1", "1.6.2", "1.6.3", "1.6.4", "1.7", "1.7.1", "1.7.2", "2.1", "2.2", "2.2.1", "2.2.2", "2.3", "2.3.1", "2.3.2",
  "2.3.2.1", "2.4.1", "2.4.2", "2.5.1", "2.6.1", "2.6.2", "2.7.1", "2.8.1", "2.8.2", "2.8.3", "2.9.1", "2.10.1", "2.10.2", "2.10.3", "2.11",
]);
const LABEL_RE = /^(\d{1,2}(?:\.\d{1,2}){1,3})\s+([A-Za-zÆØÅæøå«»"“(].*)$/;

function isLabelLine(line: string): boolean {
  const m = LABEL_RE.exec(line);
  return !!m && KRT_KEYS.has(m[1]);
}

// Felter i seksjon 2.3–2.10 har alltid «etikett : verdi» på samme linje. Hvis tekstuttrekket har slått sammen linjer, deler vi dem igjen.
const INLINE_SPLIT_RE =
  /\s+(?=(?:2\.(?:3\.1|3\.2|3\.2\.1|4\.1|4\.2|5\.1|6\.1|6\.2|8\.1|8\.2|8\.3|9\.1|10\.1|10\.2|10\.3)) [^\d:][^:\n]{2,90}? : )/g;

interface Entry { key: string; label: string; value: string }

const SECTION_HEADING_RE = /^(?:[12]\s+[A-ZÆØÅ][a-zæøå]|Finanstilsynet$|The Financial Supervisory Authority)/;
const BOILERPLATE_RE =
  /^(?:Dersom (?:transaksjonen|det er)|If more than one transaction|Dersom det er gjennomf|primærinnsider\. Da f|Da f[åa]r du|primary insider\. You|If the transaction)/i;

function toEntries(lines: string[]): { entries: Entry[]; comment: string | null } {
  // 1) del opp sammenslåtte linjer
  const flat: string[] = [];
  for (const l of lines) {
    const parts = l.replace(INLINE_SPLIT_RE, "\n").split("\n");
    for (const p of parts) if (p.trim()) flat.push(p.trim());
  }
  const entries: Entry[] = [];
  let cur: { key: string; label: string; inline: boolean; vals: string[] } | null = null;
  let comment: string[] | null = null;
  const flush = () => {
    if (cur) entries.push({ key: cur.key, label: cur.label, value: cur.vals.join(" ").trim() });
    cur = null;
  };
  for (const line of flat) {
    if (comment) { comment.push(line); continue; }
    const m = LABEL_RE.exec(line);
    if (m && KRT_KEYS.has(m[1])) {
      flush();
      const key = m[1];
      if (key === "2.11") { comment = []; const rest = m[2].replace(/^(Kommentar|Comment)\s*:?\s*/i, "").trim(); if (rest) comment.push(rest); continue; }
      const im = /^(.*?)\s*:\s+(\S.*)$/.exec(m[2]);
      if (im) cur = { key, label: im[1], inline: true, vals: [im[2]] };
      else cur = { key, label: m[2].replace(/:\s*$/, ""), inline: false, vals: [] };
      continue;
    }
    if (!cur) continue;
    if (SECTION_HEADING_RE.test(line)) { flush(); continue; }
    if (BOILERPLATE_RE.test(line)) continue;
    // Fortsettelseslinjer: alltid for felter uten inline-verdi, og for 2.4.2 (fritekst). Ellers ignoreres de (forklaringstekst).
    if (!cur.inline || cur.key === "2.4.2") cur.vals.push(line);
  }
  flush();
  const c = comment ? clean(comment.filter((l) => !BOILERPLATE_RE.test(l)).join(" ")) : null;
  return { entries, comment: c };
}

function splitForms(lines: string[]): string[][] {
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^KRT-1500\b/i.test(lines[i]) && /(skjema|form)/i.test(lines[i])) starts.push(i);
  }
  if (!starts.length) return [lines];
  const chunks: string[][] = [];
  for (let k = 0; k < starts.length; k++) {
    // ta med «Finanstilsynet» / «The Financial Supervisory Authority of Norway» rett over tittelen
    let s = starts[k];
    if (s > 0 && /^(Finanstilsynet|The Financial Supervisory Authority)/i.test(lines[s - 1]) && (k === 0 || s - 1 > starts[k - 1])) s -= 1;
    chunks.push(lines.slice(s, k + 1 < starts.length ? starts[k + 1] : lines.length));
  }
  // Skjemaer som går over flere sider kan gjenta tittelen: slå sammen biter uten referansenummer og uten seksjon 1.
  const merged: string[][] = [];
  for (const c of chunks) {
    const hasHeader = c.some((l) => /^(Referansenummer|Reference number|Referanse(?:nummer)?)\b/i.test(l)) ||
      c.some((l) => /^1\.[2-7]\.\d/.test(l));
    if (!hasHeader && merged.length) merged[merged.length - 1].push(...c);
    else merged.push(c.slice());
  }
  return merged;
}

const trunc = (s: string | null, n = 80) => (s == null ? "" : s.length > n ? s.slice(0, n - 1) + "…" : s);

function buildKrtTrades(chunk: string[], seqStart: number): { trades: ParsedTrade[]; meta: FormMeta } {
  const { entries, comment } = toEntries(chunk);
  const sentM = chunk.join("\n").match(/(?:Dato sendt|Date sent)\s*:?\s*(\d{1,2})\.(\d{1,2})\.(\d{4})/i);
  const sentDate = sentM ? validDate(+sentM[3], +sentM[2], +sentM[1]) : null;

  // Skjemaets header (alt før første 2.3.1/2.4.1)
  const firstTx = entries.findIndex((e) => e.key === "2.3.1" || e.key === "2.4.1");
  const headEntries = firstTx === -1 ? entries : entries.slice(0, firstTx);
  const head = new Map<string, string>();
  for (const e of headEntries) if (!head.has(e.key)) head.set(e.key, e.value);
  const h = (k: string) => clean(head.get(k));

  const kindRaw = (h("1.3.1") ?? "").toLowerCase();
  const english = /primary insider|closely associated|new notification|reporter/i.test(chunk.slice(0, 40).join(" ")) ||
    entries.some((e) => e.key === "2.9.1" && /specify date/i.test(e.label));
  const insiderName = h("1.4.2") ?? h("1.7.1");
  const relatedForetak = h("1.6.2");
  const relatedPerson = h("1.5.2");
  const related = relatedForetak ?? relatedPerson;
  const associated = /nærst|closely/.test(kindRaw) || !!related;
  const role = h("1.4.4") ?? h("1.7.2");
  const issuer = h("2.2.2") ?? clean(entries.find((e) => e.key === "2.3.2.1")?.value);
  const corrRaw = h("2.1") ?? "";
  const isCorrection = !!corrRaw && !/^(ny\b|new\b|ei ny\b)/i.test(corrRaw) && /korrig|correct|endring|amend/i.test(corrRaw);
  const meta: FormMeta = { is_correction: isCorrection, sent_date: sentDate, issuer_name: issuer, language: english ? "en" : "no", comment };

  // Transaksjonsblokker: ny blokk ved 2.3.1, eller når en nøkkel gjentas i gjeldende blokk.
  const blocks: Map<string, string>[] = [];
  let cur: Map<string, string> | null = null;
  const labels = new Map<string, string>();
  for (const e of (firstTx === -1 ? [] : entries.slice(firstTx))) {
    if (!/^2\.(3\.|4\.|5\.|6\.|7\.|8\.|9\.|10\.)/.test(e.key)) continue;
    if (e.key === "2.3.1" || !cur || cur.has(e.key)) { cur = new Map(); blocks.push(cur); }
    cur.set(e.key, e.value);
    labels.set(e.key, e.label);
  }

  const trades: ParsedTrade[] = [];
  let seq = seqStart;
  for (const b of blocks) {
    const g = (k: string) => clean(b.get(k));
    const typeRaw = g("2.4.1");
    const descRaw = g("2.4.2");
    if (!typeRaw && !g("2.8.2")) continue;
    const trade_type = mapTradeType(typeRaw, descRaw);
    const optRaw = g("2.5.1");
    const option_program = optRaw == null ? null : /^(ja|yes)\b/i.test(optRaw) ? true : /^(nei|no|nei)\b/i.test(optRaw) ? false : null;
    let currency = g("2.6.1");
    if (currency && /annen|annan|other/i.test(currency)) currency = g("2.6.2");
    currency = currency ? (/^[A-Za-z]{3}$/.test(currency.trim()) ? currency.trim().toUpperCase() : null) : null;
    const price = parseAmount(g("2.8.1"), "price", "no");
    const quantity = parseAmount(g("2.8.2"), "qty", "no");
    const total = parseAmount(g("2.8.3"), "sum", "no");
    const dateRaw = g("2.9.1");
    let trade_date = parseDateAny(dateRaw, english ? "mdy" : "dmy");
    const notes: string[] = [];
    // Sanity: handelsdato kan ikke ligge etter innsendingsdato. Prøv ellers motsatt rekkefølge dag/mnd.
    if (trade_date && sentDate && trade_date > addDays(sentDate, 1)) {
      const m = /(\d{1,2})[/.](\d{1,2})[/.](\d{4})/.exec(dateRaw ?? "");
      const alt = m ? validDate(+m[3], +m[1], +m[2]) ?? validDate(+m[3], +m[2], +m[1]) : null;
      if (alt && alt <= addDays(sentDate, 1) && alt !== trade_date) { trade_date = alt; notes.push("dato byttet dag/mnd"); }
      else notes.push("handelsdato etter innsendingsdato");
    }
    let venue = g("2.10.1");
    if (venue && /other trading venue|annen handelsplass|annan handelsplass/i.test(venue)) {
      const v2 = g("2.10.2"), mic = g("2.10.3");
      venue = [v2, mic ? `(${mic})` : null].filter(Boolean).join(" ") || venue;
    }
    const isin = (g("2.3.2") ?? "").replace(/\s/g, "").toUpperCase();
    const instrument = g("2.3.1");

    const isShareLike = !instrument || /aksje|share|egenkapitalbevis|equity cert|stock/i.test(instrument);
    const openType = trade_type === "buy" || trade_type === "sell";
    // is_open_market: type + opsjonsfelt + instrument her; meldingskontekst (tildeling/emisjon osv.) legges på i parseMessage.
    let is_open_market = openType && option_program !== true && isShareLike;
    if (/^XOFF\b/i.test(venue ?? "") || /utenfor en handelsplass|utanfor ein handelsplass|outside a trading venue|off.?venue/i.test(venue ?? "")) {
      // handel utenfor handelsplass er ikke «ordinært markedskjøp»
      is_open_market = false;
    }
    if (is_open_market && comment && INDICATOR_RE.test(comment)) is_open_market = false;

    // konsistens pris*volum vs total
    let consistent: boolean | null = null;
    if (price != null && quantity != null && total != null && total > 0) {
      const calc = price * quantity;
      consistent = Math.abs(calc - total) / total <= 0.02;
      if (!consistent) notes.push(`pris*volum=${Math.round(calc * 100) / 100} ≠ total ${total}`);
    }
    // pris 0 på kjøp/salg er ikke en reell pris
    let priceOut = price;
    if (openType && price != null && price <= 0) { priceOut = null; notes.push("pris 0 ignorert"); }

    const name = insiderName ?? related;
    let confidence: Confidence = "high";
    const missingCore = trade_type === "unknown" || quantity == null || quantity <= 0 || !trade_date;
    if (missingCore) confidence = "low";
    else {
      const weak = (openType && priceOut == null) || !currency || !name || consistent === false || notes.some((n) => /dato|handelsdato/.test(n));
      if (weak) confidence = "medium";
    }

    if (confidence === "low") is_open_market = false; // «bekreftet» krever minst medium

    const ev = [
      typeRaw ? `2.4.1=${typeRaw}` : "", descRaw ? `2.4.2=${trunc(descRaw, 50)}` : "", optRaw ? `2.5.1=${optRaw}` : "",
      g("2.8.1") ? `2.8.1=${g("2.8.1")}` : "", g("2.8.2") ? `2.8.2=${g("2.8.2")}` : "", g("2.8.3") ? `2.8.3=${g("2.8.3")}` : "",
      dateRaw ? `2.9.1=${dateRaw}` : "", venue ? `2.10.1=${trunc(venue, 30)}` : "", currency ? `2.6.1=${currency}` : "",
      ...notes,
    ].filter(Boolean).join("; ");

    trades.push({
      seq: seq++,
      insider_name: insiderName ?? (associated ? null : related),
      insider_role: role,
      role_class: classifyRole(role),
      related_entity: associated ? related : null,
      is_closely_associated: associated,
      trade_type,
      is_open_market,
      option_program,
      instrument,
      isin: /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin) ? isin : null,
      currency,
      price: priceOut,
      quantity: quantity != null && quantity > 0 ? quantity : null,
      total_amount: total != null && total >= 0 ? total : null,
      holdings_after: null,
      trade_date,
      venue,
      source: "form",
      confidence,
      parser_version: PARSER_VERSION,
      evidence: ev.slice(0, 400),
    });
  }
  return { trades, meta };
}

function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** True hvis teksten ser ut som et KRT-1500-skjema (norsk, engelsk eller nynorsk). */
export function looksLikeKrt1500(text: string): boolean {
  const head = String(text ?? "").slice(0, 1500);
  return /KRT-1500/i.test(head) && /(2\.4\.1|Transaksjonstype|Transaction type|Transaksjonstype)/i.test(String(text));
}

export function parseKrt1500Detailed(text: string): KrtParseResult {
  const lines = normalizeLines(text);
  const forms = splitForms(lines);
  const trades: ParsedTrade[] = [];
  const metas: FormMeta[] = [];
  for (const f of forms) {
    const { trades: t, meta } = buildKrtTrades(f, trades.length + 1);
    if (t.length) { trades.push(...t); metas.push(meta); }
  }
  return { trades, forms: metas };
}

export function parseKrt1500(text: string): ParsedTrade[] {
  return parseKrt1500Detailed(text).trades;
}

// ---------------------------------------------------------------------------
// Konteksttegn som gjør at et «kjøp/salg» ikke er ordinær markedshandel
// ---------------------------------------------------------------------------

export const INDICATOR_RE = new RegExp(
  [
    "tildel", "emisjon", "tegning", "tegnet", "tilbud", "incentiv", "opsjon", "l[åa]n\\b", "utl[åa]n", "overf[øo]r", "bonus", "ansattes?\\b", "aksjeprogram",
    "spareprogram", "sparepro", "kapitalforh[øo]yelse", "fusjon", "bytte\\b", "konkurs", "pant", "gave\\b", "frigivelse", "tingsinnskudd", "aksjesparing",
    "allocat", "allot", "award", "grant", "subscri", "offering", "incentive", "option", "\\bloan", "lending", "transfer", "employee share",
    "share saving", "savings (?:plan|program)", "share programme", "share program", "\\brsu", "\\bpsu", "ltip", "vesting", "\\bvest", "release of", "merger", "exchange(?:d)? (?:shares|his|her|their|for)",
    "right issue", "rights issue", "private placement", "directed issue", "redeliver", "redelivery", "settlement of", "matching share", "bonus share", "bankruptcy", "warrant", "underwrit",
    "tender offer", "dividend reinvest", "utbytte", "reinvest", "\\bdrip\\b", "performance share", "restricted share",
  ].join("|"),
  "i",
);

/** Avgrenser meldingsteksten til selve kunngjøringen (kutter bort «About», kontaktinfo og juridisk boilerplate). */
export function trimBodyForContext(body: string | null | undefined): string {
  const b = String(body ?? "");
  const cut = b.search(/\n\s*(?:About\b|Om\s+[A-ZÆØÅ]|For (?:more|further) information|For ytterligere|Contact(?:s)?:?\s*\n|Kontakt|Disclosure regulation|This information is (?:subject|considered)|Denne informasjonen er)/i);
  return (cut > 200 ? b.slice(0, cut) : b.slice(0, 2500)).slice(0, 2500);
}

// ---------------------------------------------------------------------------
// MAR-vedlegg (ESMA-malen i Kommisjonens gjennomføringsforordning 2016/523), selskapsutfylt PDF
// ---------------------------------------------------------------------------

export function looksLikeMarAnnex(text: string): boolean {
  const t = String(text ?? "");
  return /Details of the (?:person|primary insider|reporting person)/i.test(t) && /(Nature of the\s+transaction|Description of the\s+financial)/i.test(t);
}

const NUM_TOKEN_RE = /\d{1,3}(?:[ ,]\d{3})+(?:\.\d+)?(?![\d])|\d+(?:[.,]\d+)?/g;
const CUR_RE = /\b(NOK|SEK|USD|EUR|DKK|GBP|CAD|CHF)\b/i;

/** Fjerner standard instruksjonstekst som ESMA-malen/AFM-skjemaet har mellom etikett og verdi. */
function stripAnnexBoilerplate(s: string): string {
  return s
    .replace(/For natural persons:[^.]*\.\s*/gi, "")
    .replace(/For legal persons:[^.]*?(?:if applicable|applicable)\.?\s*/gi, "")
    .replace(/For persons discharging managerial responsibilities:[^.]*?(?:e\.g\.\s*CEO,\s*CFO\.?)\s*/gi, "")
    .replace(/For persons closely associated,?\s*[-–•]?\s*An indication that[^;]*;\s*[-–•]?\s*Name and position of the relevant person discharging managerial responsibilities\.?\s*/gi, "")
    .replace(/Indication that this is an initial notification[^.]*\.(?:\s*In case of correction[^.]*\.)?\s*/gi, "")
    .replace(/Full name of the entity\s*/gi, "")
    .replace(/Legal Entity Identifier code[^.]*\.?\s*/gi, "")
    .replace(/Indication as to the nature of the instrument:?[^]*?(?:an emission allowance[^.]*\.|emission allowance\.)/gi, "")
    .replace(/\(i\.e\.[^)]*\)/gi, "")
    .replace(/Description of the transaction type using[^]*?596\/2014\.?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function splitAnnexForms(lines: string[]): string[][] {
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^1\.?\s+Details of the (?:person|primary insider|reporting person|pca|pdmr|primary)/i.test(lines[i])) starts.push(i);
  }
  if (!starts.length) return [];
  return starts.map((s, k) => lines.slice(s, k + 1 < starts.length ? starts[k + 1] : lines.length));
}

function between(f: string, startRe: RegExp, endRe: RegExp | null): string | null {
  const m = startRe.exec(f);
  if (!m) return null;
  const rest = f.slice(m.index + m[0].length);
  if (!endRe) return rest;
  const e = endRe.exec(rest);
  return e ? rest.slice(0, e.index) : rest;
}

const NON_SHARE_RE = /\b(bonds?|obligasjon\w*|notes?|options?|opsjon\w*|warrants?|rsus?|psus?|restricted share units?|performance share units?|derivatives?|convertible|subscription rights?|tegningsretter?|futures?|swaps?|synthetic|financial instrument linked)\b/i;
// Slutt på en regionsverdi: neste seksjon/underseksjon, tilleggsfelt eller sidefot.
const ANNEX_STOP_RE = /\s(?:4\.\d+\s+Details of the transaction|g\)\s*(?:Additional|Comments?)|Page \d+ of \d+|#\d+\/\d+\s+\d+\s*\(\d+\)|\d{1,3}\s*$)/i;

export function parseMarAnnex(text: string, ctx: { publishedAt?: string | null; body?: string | null } = {}): ParsedTrade[] {
  const lines = normalizeLines(text);
  const forms = splitAnnexForms(lines);
  const trades: ParsedTrade[] = [];
  const pubDate = ctx.publishedAt ? ctx.publishedAt.slice(0, 10) : null;
  const bodyNums = bodyNumberSet(ctx.body ?? "");
  for (const fl of forms) {
    const F = fl.join(" ").replace(/\s+/g, " ");
    const nameRaw = between(F, /^1\.?\s+Details of[^]*?a\)\s*Name/i, /\s2\.?\s+(?:Reason for the notification|a\)\s*Position)/i);
    const name = clean(stripAnnexBoilerplate(nameRaw ?? "").replace(/[\s.,;:]+$/, "").replace(/\s+(?:Reg\.?\s*nr|Org\.?\s*no|LEI code)\b.*$/i, "").replace(/\bN\/A\b.*$/i, "").replace(/\bPage \d.*$/i, ""));
    const posRaw = between(F, /a\)\s*Position\s*\/\s*status/i, /\bb\)\s*Initial/i);
    const posClean = clean(stripAnnexBoilerplate(posRaw ?? ""));
    // én blokk per «Description of the financial instrument»
    const parts = F.split(/(?=(?:a\)\s*(?:a\)\s*)?)?Description of the\s+financial)/i).filter((p) => /Description of the\s+financial/i.test(p));
    const associated = !!posClean && /closely associated|nærstående|related part|\bPCA\b|close associate|close related|closely related/i.test(posClean);
    let insiderName: string | null = name;
    let related: string | null = null;
    let assocRest = "";
    if (associated) {
      related = name;
      const kwRe = /(?:wholly owned by|owned by|controlled by|closely (?:associated|related) (?:with|to)|related (?:part(?:y|ies)) to|associated with|close associates? (?:of|to)|spouse of|wife of|husband of)\s+(?:the\s+|a\s+)?(?:(?:ceo|cfo|board member|director|chair\w*|primary insider|pdmr),?\s+)?/gi;
      let mm: RegExpExecArray | null = null;
      for (const k of (posClean ?? "").matchAll(kwRe)) {
        const r = /^([A-ZÆØÅ][\p{L}.'’\-]+(?:\s+[A-ZÆØÅ][\p{L}.'’\-]+){1,4})/u.exec((posClean ?? "").slice((k.index ?? 0) + k[0].length));
        if (r) { mm = r; assocRest = (posClean ?? "").slice((k.index ?? 0) + k[0].length + r[0].length).replace(/^[\s,.;:–-]+/, "").trim(); break; }
      }
      insiderName = mm ? mm[1].replace(/[\s.,;:]+$/, "") : null;
    }
    const roleText = associated && assocRest && assocRest.length <= 160 && posClean && posClean.length > 90 ? assocRest : posClean && posClean.length <= 160 ? posClean : null;
    for (const part of parts) {
      const cut = (re: RegExp) => { const i = part.search(re); return i === -1 ? part.length : i; };
      const aText = part.slice(0, cut(/(?:\bb\)\s*(?:b\)\s*)?)?(?:Nature|Type) of (?:the\s+)?transaction/i));
      const natRaw = between(part, /(?:Nature|Type) of (?:the\s+)?transaction/i, /(?:\bc\)\s*(?:c\)\s*)?)?Price\(s\)/i);
      const nat = clean(stripAnnexBoilerplate(natRaw ?? ""));
      const cRaw = between(part, /Price\(s\)\s*and\s*volume\(s\)/i, /(?:\bd\)\s*(?:d\)\s*)?)?Aggregat|(?:\b[de]\)\s*)?Date of (?:the\s+)?transaction/i) ?? "";
      const dRaw = between(part, /Aggregated\s*information/i, /(?:\b[de]\)\s*)?Date of (?:the )?trans/i) ?? "";
      const dateRaw = between(part, /Date of (?:the\s+)?transaction/i, /(?:\b[ef]\)\s*)?Place of (?:the )?trans/i);
      let placeRaw = between(part, /Place of (?:the\s+)?transaction/i, null);
      if (placeRaw) { placeRaw = placeRaw.replace(/\s+(?:NOTIFICATION BY|\d{1,2}\s+Details of)[^]*$/i, ""); const st = ANNEX_STOP_RE.exec(" " + placeRaw); placeRaw = st ? (" " + placeRaw).slice(0, st.index).trim() : placeRaw; }

      const isinM = /ISIN[^A-Z0-9]{0,6}([A-Z]{2}\s?[A-Z0-9]{3}\s?[A-Z0-9]{3}\s?[A-Z0-9]{3}\s?\d)/.exec(aText) ?? /\b([A-Z]{2}[A-Z0-9]{9}\d)\b/.exec(aText);
      const isin = isinM ? isinM[1].replace(/\s/g, "") : null;
      let instrText = aText
        .replace(/^a\)\s*(?:a\)\s*)?Description of the\s+financial\s+instrument,?\s*type of\s+instrument(?:\s*and\s*identification code)?/i, "")
        .replace(/Identification code/gi, "").replace(/Instrument identification code \(ISIN\)/gi, "")
        .replace(/ISIN[:\s]*[A-Z]{2}[A-Z0-9 ]{9,14}/gi, "").replace(/\b[A-Z]{2}[A-Z0-9]{9}\d\b/g, "");
      instrText = stripAnnexBoilerplate(instrText).replace(/\b[1-6]\.\s*(?=[1-6]\.|$)/g, "").replace(/^[\s,.:\-–]+|[\s,.:\-–]+$/g, "");
      const instr = clean(instrText);
      const nonShare = !!instr && NON_SHARE_RE.test(instr);
      const trade_type = nat ? classifyAnnexType(nat) : "unknown";

      const cur = (CUR_RE.exec(cRaw) ?? CUR_RE.exec(dRaw))?.[1]?.toUpperCase() ?? null;
      const cBody = cRaw.replace(/Price\(s\)(?:\s*in\s*[A-Z]{3})?/gi, " ").replace(/Volume\(s\)/gi, " ").replace(/per share/gi, " ").replace(/\b[A-Z]{3}\b:?/g, " ");
      const pct = /%/.test(cBody);
      const toks = (cBody.match(NUM_TOKEN_RE) ?? []).map((x) => x.trim());
      const rows: { price: number | null; vol: number | null }[] = [];
      for (let i = 0; i + 1 < toks.length; i += 2) rows.push({ price: parseAmount(toks[i], "price"), vol: parseAmount(toks[i + 1], "qty") });
      let price: number | null = null, quantity: number | null = null;
      const notes: string[] = [];
      if (rows.length === 1 && toks.length === 2) { price = rows[0].price; quantity = rows[0].vol; }
      else if (rows.length > 1 && toks.length % 2 === 0 && rows.every((r) => r.price != null && r.vol != null)) {
        const tv = rows.reduce((x, r) => x + (r.vol as number), 0);
        const tp = rows.reduce((x, r) => x + (r.vol as number) * (r.price as number), 0);
        quantity = tv; price = Math.round((tp / tv) * 1e6) / 1e6; notes.push(`aggregert fra ${rows.length} rader`);
      } else if (toks.length === 1) { quantity = parseAmount(toks[0], "qty"); }
      if (pct) { price = null; notes.push("pris i prosent"); }
      if (price != null && price <= 0) price = null;
      if (quantity != null && quantity <= 0) quantity = null;
      let trade_date = parseDateAny(dateRaw ?? "", "dmy");
      if (trade_date && pubDate && trade_date > addDays(pubDate, 1)) {
        const m = /(\d{1,2})[/.](\d{1,2})[/.](\d{4})/.exec(dateRaw ?? "");
        const alt = m ? validDate(+m[3], +m[1], +m[2]) : null;
        if (alt && alt <= addDays(pubDate, 1)) { trade_date = alt; notes.push("dato byttet dag/mnd"); } else notes.push("handelsdato etter publisering");
      }
      const venue = clean((placeRaw ?? "").replace(/[.;]+$/, "").slice(0, 120));
      const openType = trade_type === "buy" || trade_type === "sell";
      const isOffVenue = /\bXOFF\b|outside (?:of )?(?:a )?trading venue|off[- ]?(?:market|venue)|\bOTC\b|utenfor/i.test(venue ?? "");
      const is_open_market = openType && !nonShare && !isOffVenue;
      const who = insiderName ?? related;
      let confidence: Confidence = "low";
      const core = trade_type !== "unknown" && quantity != null && !!trade_date && (!openType || price != null) && !nonShare && !!who;
      if (core && notes.every((n) => !/dato|prosent/.test(n))) {
        confidence = "medium";
        if (quantity != null && bodyNums.has(quantity) && (price == null || bodyNums.has(price))) confidence = "high";
      }
      const ev = [`1a=${trunc(name, 40)}`, `2a=${trunc(posClean, 40)}`, nat ? `4b=${trunc(nat, 40)}` : "", price != null ? `4c.pris=${price}` : "", quantity != null ? `4c.vol=${quantity}` : "",
        dateRaw ? `4e=${trunc(clean(dateRaw), 30)}` : "", venue ? `4f=${trunc(venue, 30)}` : "", ...notes].filter(Boolean).join("; ");
      trades.push({
        seq: trades.length + 1,
        insider_name: insiderName,
        insider_role: roleText,
        role_class: associated ? classifyAssociatedRole(roleText) : classifyRole(roleText),
        related_entity: related,
        is_closely_associated: associated,
        trade_type,
        is_open_market,
        option_program: null,
        instrument: instr ? trunc(instr, 120) : null,
        isin: isin && /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin) ? isin : null,
        currency: cur,
        price,
        quantity,
        total_amount: null,
        holdings_after: null,
        trade_date,
        venue,
        source: "form",
        confidence,
        parser_version: ANNEX_PARSER_VERSION,
        evidence: ev.slice(0, 400),
      });
    }
  }
  return trades;
}

/** For nærstående: «Closely associated person to X, Chair of the Board» -> rollen til primærinnsideren. */
function classifyAssociatedRole(text: string | null): RoleClass {
  if (!text) return "unknown";
  const after = text.replace(/^.*?(?:associated|related|associate|PCA)[^,]*?(?:with|to|of)\s+(?:the\s+|a\s+primary insider\s+)?/i, "");
  const cand = after.includes(",") ? after.slice(after.indexOf(",") + 1) : after;
  if (/\bdirector\b/i.test(text) && !/\b(ceo|cfo|chief|managing|executive)\b/i.test(text)) return "board";
  const r = classifyRole(cand);
  if (r !== "other" && r !== "unknown") return r;
  const rr = classifyRole(text.replace(/closely associated|close associate|person|company|legal|party|parties|related/gi, " "));
  if (/\b(director|board member|member of the board|chair\w*)\b/i.test(text) && rr !== "ceo" && rr !== "cfo") return "board";
  return rr;
}

function classifyAnnexType(nat: string): TradeType {
  const s = nat.toLowerCase();
  const hasBuy = /\b(purchase\w*|bought|buy\w*|acquisition|acquired|kjøp\w*|erverv\w*)\b/.test(s);
  const hasSell = /\b(sale\w*|sold|sell\w*|disposal\w*|disposed|salg|solgt|avhend\w*)\b/.test(s);
  if (/\b(subscri\w*|tegning)\b/.test(s)) return "subscription";
  if (/\b(allocat\w*|award\w*|grant\w*|tildel\w*)\b/.test(s)) return "allocation";
  if (/\bexercis\w*|utøv\w*/.test(s)) return "exercise";
  if (/\bgift\b|donation|gave\b/.test(s)) return "gift";
  if (/\bpledg\w*|pant\w*/.test(s)) return "pledge";
  if (hasBuy && hasSell) return "unknown";
  if (hasBuy) return "buy";
  if (hasSell) return "sell";
  if (/loan|lending|transfer|redeliver|settlement|exchange|merger|options?/.test(s)) return "other";
  return "unknown";
}

function bodyApprox(set: Set<number>, v: number): boolean {
  for (const n of set) if (n > 0 && Math.abs(n - v) / v < 0.002) return true;
  return false;
}

function bodyNumberSet(body: string): Set<number> {
  const out = new Set<number>();
  for (const t of body.replace(/ /g, " ").match(NUM_TOKEN_RE) ?? []) {
    for (const k of ["qty", "price"] as const) {
      const v = parseAmount(t, k);
      if (v != null) out.add(v);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Meldingstekst (fallback når det ikke finnes lesbart skjema)
// ---------------------------------------------------------------------------

export interface BodyCtx {
  title?: string | null;
  /** ISO-tidspunkt for publisering (brukes for «i dag/today» og datoer uten årstall). */
  publishedAt?: string | null;
  issuerName?: string | null;
}

const CURR = "NOK|SEK|EUR|USD|DKK|GBP|CAD|CHF|kr\\.?|kroner";
const NUM = "\\d[\\d\\s.,\\u00A0]*\\d|\\d";
const MONTH_RE = "januar|february|februar|january|mars|march|april|mai|may|juni|june|juli|july|august|september|oktober|october|november|desember|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|okt|oct|nov|des|dec";
const NAME_TOKEN = "(?:[A-ZÆØÅÄÖÜ][\\p{L}'’\\-]+|[A-ZÆØÅÄÖÜ]\\.)";
const NAME_RE_SRC = `${NAME_TOKEN}(?:\\s+(?:${NAME_TOKEN}|van|von|de|der|den|af|av|di|la|le|bin)){1,4}`;
const COMPANY_WORD_RE = /\b(AS|ASA|AB|Ltd\.?|Limited|plc|PLC|N\.V\.|Inc\.?|Holding|Holdings|Invest|Group|Gruppen|Capital|Partners|Eiendom|Management|A\/S|SE|GmbH|Fund|Trust)\b/;

const VERB_RES: { type: TradeType; re: RegExp }[] = [
  { type: "subscription", re: /\b(subscribed (?:for)?|has subscribed|har tegnet|tegnet|subscription of)\b/i },
  { type: "allocation", re: /\b(allocated|has been allocated|have been allocated|been awarded|were awarded|awarded|granted|tildelt|er tildelt|fikk tildelt)\b/i },
  { type: "exercise", re: /\b(exercised|utøvd|har utøvd)\b/i },
  { type: "gift", re: /\b(gifted|donated|gave|gitt bort|mottatt gave)\b/i },
  { type: "pledge", re: /\b(pledged|pantsatt)\b/i },
  { type: "sell", re: /\b(sold|disposed of|has sold|have sold|solgt|har solgt|avhendet|har avhendet|sale of)\b/i },
  { type: "buy", re: /\b(purchased|has purchased|bought|has bought|acquired|has acquired|have purchased|kjøpt|har kjøpt|kjøpte|erverver|ervervet|har ervervet|buys|acquisition of)\b/i },
];

function oslodate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

function splitSentences(body: string): string[] {
  const paras = String(body ?? "").replace(/\r\n?/g, "\n").replace(/[  ]/g, " ").split(/\n\s*\n/);
  const out: string[] = [];
  for (let p of paras) {
    p = p.replace(/\s*\n\s*/g, " ").replace(/\s+/g, " ").trim();
    p = p.replace(/^\d{1,2}\.\s+(?=[A-ZÆØÅ])/, "");
    if (!p) continue;
    for (const s of p.split(/(?<=[.!?])\s+(?=[A-ZÆØÅ0-9("“])/)) if (s.trim()) out.push(s.trim());
  }
  return out;
}

function findPrice(s: string): { price: number | null; currency: string | null } {
  const curOf = (c: string | undefined) => (c ? (/^(kr|kroner)/i.test(c) ? "NOK" : c.toUpperCase()) : null);
  const pats: RegExp[] = [
    new RegExp(`(?:average|weighted average|gjennomsnitt\\w*|snitt\\w*)\\s+(?:share |purchase |sales? |transaction )?(?:price|kurs|pris)[^\\d]{0,40}?(?:\\b(${CURR})\\s*)?(${NUM})`, "i"),
    new RegExp(`(?:\\bat|\\btil|\\bfor)\\s+(?:a |an |en |ett )?(?:price|kurs|pris)(?: of| på)?\\s*(?:\\b(${CURR})\\s*)?(${NUM})`, "i"),
    new RegExp(`(?:\\bat|\\btil|\\bfor|\\bto)\\s+(?:approximately |ca\\.? |about )?(?:\\b(${CURR})\\s*)(${NUM})\\s*(?:per|pr\\.?|each|\\/)`, "i"),
    new RegExp(`\\b(${CURR})\\s*(${NUM})\\s*(?:per|pr\\.?)\\s*(?:share|aksje|andel|egenkapitalbevis)`, "i"),
    new RegExp(`(${NUM})\\s*(${CURR})\\s*(?:per|pr\\.?)\\s*(?:share|aksje|andel)`, "i"),
  ];
  for (let i = 0; i < pats.length; i++) {
    const m = pats[i].exec(s);
    if (!m) continue;
    let cur: string | undefined, num: string | undefined;
    if (i === 4) { num = m[1]; cur = m[2]; } else { cur = m[1]; num = m[2]; }
    // «NOK 38,5 per aksje.» kan ha avsluttende skilletegn
    num = num?.replace(/[.,\s]+$/, "");
    const v = parseAmount(num, "price");
    if (v != null && v > 0) return { price: v, currency: curOf(cur) ?? curOf(CUR_RE.exec(s)?.[1]) };
  }
  return { price: null, currency: curOf(CUR_RE.exec(s)?.[1]) };
}

function findDate(s: string, pub: string | null): string | null {
  const d = parseDateAny(s, "dmy");
  if (d) return d;
  const m = new RegExp(`\\b(\\d{1,2})\\.?\\s+(?:of\\s+)?(${MONTH_RE})\\b(?!\\s*\\.?\\s*\\d{4})`, "i").exec(s);
  if (m && pub && MONTHS[m[2].toLowerCase()]) {
    const y = +pub.slice(0, 4);
    const cand = validDate(y, MONTHS[m[2].toLowerCase()], +m[1]);
    if (cand && cand <= addDays(pub, 1)) return cand;
    return validDate(y - 1, MONTHS[m[2].toLowerCase()], +m[1]);
  }
  const m2 = new RegExp(`\\b(${MONTH_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*,?\\s*\\d{4})`, "i").exec(s);
  if (m2 && pub && MONTHS[m2[1].toLowerCase()]) {
    const cand = validDate(+pub.slice(0, 4), MONTHS[m2[1].toLowerCase()], +m2[2]);
    if (cand && cand <= addDays(pub, 1)) return cand;
  }
  if (/\b(today|i dag|idag)\b/i.test(s)) return pub;
  return null;
}

function extractHoldings(text: string): number | null {
  const found = new Set<number>();
  const re = new RegExp(`(?:after|following|etter)\\b[^.]{0,140}?\\b(?:holds?|owns?|controls?|eier|innehar|har|beholdning)\\b[^.]{0,80}?(${NUM})\\s+(?:\\w+\\s+)?(?:shares|aksjer|egenkapitalbevis|equity certificates)`, "gi");
  for (const m of text.matchAll(re)) {
    const v = parseAmount(m[1].replace(/[.,\s]+$/, ""), "qty");
    if (v != null && v > 0) found.add(v);
  }
  return found.size === 1 ? [...found][0] : null;
}

interface Subject { insider: string | null; role: string | null; related: string | null; associated: boolean }

function cleanName(n: string | null | undefined): string | null {
  if (!n) return null;
  const t = n.replace(/^(?:Mr\.?|Mrs\.?|Ms\.?|Mrs|Mr)\s+/i, "").replace(/[,.;:]+$/, "").trim();
  return t.length >= 4 ? t : null;
}

function findPerson(s: string): string | null {
  for (const m of s.matchAll(new RegExp(NAME_RE_SRC, "gu"))) {
    if (!COMPANY_WORD_RE.test(m[0])) return cleanName(m[0]);
  }
  return null;
}

function parseSubject(subject: string, issuer: string | null): Subject {
  let s = subject.replace(/^\s*\(?[^()]{0,40}\d{4}\)?\s*[-–:]\s*/, "").replace(/^[A-Za-zæøåÆØÅ ]{2,20},\s*\d{1,2}\.?\s+[A-Za-zæøå]+\s+\d{4}\s*[-–:]\s*/, "").trim();
  s = s.replace(/^(?:On|Den|Den\s+)\s+\d{1,2}\.?\s+\w+\s+\d{4},?\s*/i, "").replace(/\s+(?:has|have|har|did|today|i dag)\s*$/i, "").trim();
  const assoc = /(closely associated|closely related|close associate|nærstående|heleid av|wholly[- ]owned|fully[- ]owned|eid av|owned by|controlled by|kontrollert av|related (?:party|to))/i.exec(s);
  const issuerRe = issuer ? issuer.replace(/\s*\((?:publ|plc)\)\s*/gi, " ").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : null;
  const roleAfter = (rest: string): string | null => {
    const r = rest.replace(/^\s*[,–-]\s*/, "");
    let end = r.length;
    if (issuerRe) { const m = new RegExp(`\\s+(?:of|in|i|at|for|hos)\\s+(?:the\\s+)?${issuerRe}`, "i").exec(r); if (m) end = Math.min(end, m.index); }
    const c = r.search(/,|\s+(?:has|have|har)\b/); if (c !== -1) end = Math.min(end, c);
    const t = r.slice(0, end).replace(/\s+(?:of|in|i)\s*$/i, "").trim();
    return t && t.length <= 80 && !/\d{3}/.test(t) ? t : null;
  };
  if (assoc) {
    const head = s.slice(0, assoc.index);
    let related = head.replace(/[,\s–-]+(?:a|an|et|en)?\s*(?:company|selskap|entity|selskapet)?\s*$/i, "").replace(/[,\s]+$/, "").trim();
    related = related.replace(/^.*?[-–]\s+(?=[A-ZÆØÅ])/, "").replace(/,.*$/, "").trim();
    if (!related || related.length > 80) related = "";
    const after = s.slice(assoc.index + assoc[0].length);
    const person = findPerson(after.replace(/^[^A-ZÆØÅ]*/, "")) ?? findPerson(after);
    let role: string | null = null;
    if (person) { const i = after.indexOf(person); role = roleAfter(after.slice(i + person.length)); }
    else if (head) {
      const pm = /(?:styremedlem|styreleder|CEO|CFO|primærinnsider)/i.exec(after);
      role = pm ? pm[0] : null;
    }
    return { insider: person, role, related: related || null, associated: true };
  }
  const person = findPerson(s);
  if (!person) return { insider: null, role: null, related: null, associated: false };
  const i = s.indexOf(person);
  return { insider: person, role: roleAfter(s.slice(i + person.length)), related: null, associated: false };
}

export function parseBodyFallback(body: string, ctx: BodyCtx = {}): ParsedTrade[] {
  const text = String(body ?? "");
  if (!text.trim()) return [];
  const pub = oslodate(ctx.publishedAt);
  const sentences = splitSentences(text);
  const qtyRe = new RegExp(`(${NUM})\\s+(?:(?:ordinary|common|class [A-Z]|new|own|existing|additional)\\s+)?(?:shares|aksjer|akjer|egenkapitalbevis|equity certificates|stk\\.? aksjer)\\b`, "i");
  const cands: { s: string; idx: number; type: TradeType; verbIdx: number; qty: number; total: boolean }[] = [];
  sentences.forEach((s, idx) => {
    let hit: { type: TradeType; index: number } | null = null;
    for (const v of VERB_RES) {
      const m = v.re.exec(s);
      if (m && (!hit || m.index < hit.index)) hit = { type: v.type, index: m.index };
    }
    if (!hit) return;
    const qm = qtyRe.exec(s);
    if (!qm) return;
    const qty = parseAmount(qm[1].replace(/[.,\s]+$/, ""), "qty");
    if (qty == null || qty <= 0) return;
    // Sammendrag om «deltakere/ansatte» er program-totaler, ikke en innsiders handel.
    if (/\b(deltakere|participants|employees|ansatte|medarbeidere)\b/i.test(s.slice(0, hit.index))) return;
    cands.push({ s, idx, type: hit.type, verbIdx: hit.index, qty, total: /\b(total|totalt|samlet|in total|tilsammen)\b/i.test(s) });
  });
  if (!cands.length) return [];
  // «totalt N aksjer i to transaksjoner» + delsetninger som summerer til N: behold delene
  let use = cands;
  const totals = cands.filter((c) => c.total);
  if (totals.length && cands.length > 1) {
    const others = cands.filter((c) => !c.total);
    const sum = others.reduce((a, c) => a + c.qty, 0);
    if (others.length && totals.some((t) => t.qty === sum)) use = others;
  }
  // identiske (type, antall) i flere setninger er samme transaksjon
  const seen = new Set<string>();
  use = use.filter((c) => { const k = `${c.type}|${c.qty}`; if (seen.has(k)) return false; seen.add(k); return true; });
  if (use.length > 6) return [];

  const holdings = extractHoldings(text);
  const issuer = clean(ctx.issuerName ?? null);
  const ctxText = `${ctx.title ?? ""}\n${trimBodyForContext(text)}`;
  const indicator = INDICATOR_RE.test(ctxText);
  const trades: ParsedTrade[] = [];
  for (const c of use) {
    const prev = sentences[c.idx - 1] ?? "";
    const next = sentences[c.idx + 1] ?? "";
    const pr = findPrice(c.s);
    const price = pr.price ?? (c.idx + 1 < sentences.length && !VERB_RES.some((v) => v.re.test(next)) ? findPrice(next).price : null);
    const currency = pr.currency ?? (price != null ? findPrice(next).currency : null);
    const date = findDate(c.s, pub) ?? findDate(prev, pub);
    const subj = parseSubject(c.s.slice(0, c.verbIdx), issuer);
    const openType = c.type === "buy" || c.type === "sell";
    const notes: string[] = [];
    const full = openType && price != null && date != null && (subj.insider != null || subj.related != null) && use.length <= 3;
    const confidence: Confidence = full && !indicator ? "medium" : "low";
    if (indicator) notes.push("indikator for tildeling/program i tekst");
    const ev = `«${trunc(c.s, 220)}»${notes.length ? "; " + notes.join("; ") : ""}`;
    trades.push({
      seq: trades.length + 1,
      insider_name: subj.insider,
      insider_role: subj.role,
      role_class: classifyRole(subj.role),
      related_entity: subj.related,
      is_closely_associated: subj.associated,
      trade_type: c.type,
      is_open_market: openType && confidence !== "low" && !indicator,
      option_program: null,
      instrument: null,
      isin: null,
      currency,
      price,
      quantity: c.qty,
      total_amount: null,
      holdings_after: use.length === 1 ? holdings : null,
      trade_date: date,
      venue: null,
      source: "body",
      confidence,
      parser_version: BODY_PARSER_VERSION,
      evidence: ev.slice(0, 400),
    });
  }
  return trades;
}

// ---------------------------------------------------------------------------
// Hele meldingen: velg kilde, dedupliser, legg på meldingskontekst
// ---------------------------------------------------------------------------

export interface MessageInput {
  title: string;
  body: string | null;
  publishedAt: string;
  issuerName?: string | null;
  isCorrection?: boolean;
  /** Ekstrahert tekst per vedlegg (tom streng hvis PDF-en ikke lot seg lese), i vedleggsrekkefølge. */
  attachments: { name?: string; text: string | null }[];
}

export interface MessageParse {
  trades: ParsedTrade[];
  status: "parsed" | "no_trades";
  /** Hvilken kilde som ga handlene. */
  used: "krt" | "annex" | "krt+annex" | "body" | "none";
  /** Kort forklaring, brukes som parse_error for no_trades og som diagnostikk ellers. */
  note: string | null;
  /** True hvis noen KRT-1500-skjema er markert som korrigering (2.1). */
  form_correction: boolean;
}

const normName = (s: string | null) => (s ?? "").toLowerCase().replace(/[^\p{L}\s]/gu, " ").split(/\s+/).filter(Boolean).sort().join(" ");
const r4 = (n: number | null) => (n == null ? "" : String(Math.round(n * 10000) / 10000));
const looseKey = (t: ParsedTrade) => [t.trade_type, r4(t.quantity), t.trade_date ?? "", r4(t.price), (t.isin ?? "")].join("|");
const strictKey = (t: ParsedTrade) => [looseKey(t), normName(t.insider_name), normName(t.related_entity)].join("|");

/** Fjerner dubletter innen en kilde (identisk nøkkel inkl. navn). */
function dedupeStrict(list: ParsedTrade[]): ParsedTrade[] {
  const seen = new Set<string>();
  return list.filter((t) => { const k = strictKey(t); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Fjerner fra `lower` alle som svarer til (1:1) en transaksjon i `higher`, uavhengig av navneformat. */
function subtractMatches(higher: ParsedTrade[], lower: ParsedTrade[]): ParsedTrade[] {
  const pool = new Map<string, number>();
  for (const t of higher) pool.set(looseKey(t), (pool.get(looseKey(t)) ?? 0) + 1);
  return lower.filter((t) => {
    const k = looseKey(t); const n = pool.get(k) ?? 0;
    if (n > 0) { pool.set(k, n - 1); return false; }
    return true;
  });
}

export function parseMessage(input: MessageInput): MessageParse {
  const krt: ParsedTrade[] = [];
  const annex: ParsedTrade[] = [];
  let formCorrection = false;
  const comments: string[] = [];
  let unreadable = 0;
  for (const a of input.attachments) {
    const text = a.text ?? "";
    if (text.trim().length < 30) { unreadable++; continue; }
    try {
      if (looksLikeKrt1500(text)) {
        const r = parseKrt1500Detailed(text);
        krt.push(...r.trades);
        for (const f of r.forms) { if (f.is_correction) formCorrection = true; if (f.comment) comments.push(f.comment); }
      } else if (looksLikeMarAnnex(text)) {
        annex.push(...parseMarAnnex(text, { publishedAt: input.publishedAt, body: input.body }).filter((t) => t.trade_type !== "unknown" && t.quantity != null));
      }
    } catch (e) {
      // et dårlig vedlegg skal aldri stoppe resten av meldingen
      comments.push("");
      void e;
    }
  }
  let trades: ParsedTrade[] = dedupeStrict(krt);
  let used: MessageParse["used"] = "none";
  let note: string | null = null;
  if (trades.length) used = "krt";
  const annexLeft = subtractMatches(trades, dedupeStrict(annex));
  if (annexLeft.length) { trades = trades.concat(annexLeft); used = used === "krt" ? "krt+annex" : "annex"; }

  if (!trades.length) {
    if (input.isCorrection) {
      note = "Korrigeringsmelding uten lesbart skjema; opprinnelig melding beholdes";
    } else {
      const b = parseBodyFallback(input.body ?? "", { title: input.title, publishedAt: input.publishedAt, issuerName: input.issuerName });
      if (b.length) { trades = b; used = "body"; }
      else if (!input.attachments.length) note = "Ingen vedlegg og ingen tydelig transaksjon i meldingsteksten";
      else if (unreadable === input.attachments.length) note = "Ingen lesbar PDF (skannet/tom) og ingen tydelig transaksjon i meldingsteksten";
      else note = "Ingen kjent skjemamal i vedlegg og ingen tydelig transaksjon i meldingsteksten";
    }
  }

  // Valuta mangler i vedlegget: bruk meldingsteksten hvis den nevner nøyaktig én valuta.
  const curs = new Set<string>();
  for (const m of (input.body ?? "").matchAll(new RegExp(`\\b(NOK|SEK|EUR|USD|DKK|GBP)\\b`, "g"))) curs.add(m[1]);
  if (curs.size === 1) for (const t of trades) if (!t.currency && t.price != null) { t.currency = [...curs][0]; t.evidence = `${t.evidence ?? ""}; valuta fra meldingstekst`.slice(0, 400); }
  // Filer kan ha byttet om «pris» og «volum» i skjemaet (sett i praksis: volum 45,3406 og pris 309 702).
  // Et brøkvolum sammen med et heltallig «pris» er upålitelig; bytt kun når meldingsteksten bekrefter begge tall.
  const bodyNums = bodyNumberSet(input.body ?? "");
  for (const t of trades) {
    if (t.source !== "form" || t.price == null || t.quantity == null) continue;
    if (!Number.isInteger(t.quantity) && Number.isInteger(t.price) && t.price > t.quantity) {
      if (bodyNums.has(t.price) && bodyApprox(bodyNums, t.quantity)) {
        const [p, q] = [t.quantity, t.price];
        t.price = p; t.quantity = q;
        t.confidence = t.confidence === "high" ? "medium" : t.confidence;
        t.evidence = `${t.evidence ?? ""}; pris/volum byttet om (bekreftet av meldingstekst)`.slice(0, 400);
      } else {
        t.confidence = t.confidence === "high" ? "medium" : t.confidence;
        t.evidence = `${t.evidence ?? ""}; brøkvolum med heltallspris (mulig ombyttet felt)`.slice(0, 400);
      }
    }
  }
  // Meldingskontekst: tildeling/emisjon/program osv. betyr at det ikke er ordinær markedshandel.
  const ctxText = `${input.title}\n${trimBodyForContext(input.body)}\n${comments.join("\n")}`;
  const indicator = INDICATOR_RE.exec(ctxText);
  if (indicator) {
    for (const t of trades) {
      if (t.is_open_market) {
        t.is_open_market = false;
        t.evidence = `${t.evidence ? t.evidence + "; " : ""}ikke åpen markedshandel pga. «${indicator[0].toLowerCase()}» i meldingen`.slice(0, 400);
      }
    }
  }
  // Beholdning etter handel fra teksten, kun når den er entydig (én handel, ett tall).
  if (trades.length === 1 && trades[0].source === "form" && trades[0].holdings_after == null) {
    const h = extractHoldings(input.body ?? "");
    if (h != null) { trades[0].holdings_after = h; trades[0].evidence = `${trades[0].evidence ?? ""}; holdings_after fra meldingstekst`.slice(0, 400); }
  }
  // Kjøp og salg av samme antall samme dag for samme person er netto null (f.eks. omlegging), ikke et signal.
  for (const a of trades) {
    if (a.trade_type !== "buy" || !a.is_open_market) continue;
    const b = trades.find((x) => x !== a && x.trade_type === "sell" && x.is_open_market && x.quantity === a.quantity && x.trade_date === a.trade_date &&
      normName(x.insider_name ?? x.related_entity) === normName(a.insider_name ?? a.related_entity));
    if (b) for (const t of [a, b]) { t.is_open_market = false; t.evidence = `${t.evidence ?? ""}; kjøp og salg av samme antall samme dag (netto null)`.slice(0, 400); }
  }
  for (const t of trades) if (t.confidence === "low") t.is_open_market = false; // «bekreftet» krever minst medium
  trades.forEach((t, i) => (t.seq = i + 1));
  return { trades, status: trades.length ? "parsed" : "no_trades", used, note, form_correction: formCorrection };
}

// ---------------------------------------------------------------------------
// Dublettkontroll på tvers av meldinger (norsk/engelsk versjon, korrigering som gjentar samme handel)
// ---------------------------------------------------------------------------

type TradeLike = Pick<ParsedTrade, "trade_type" | "quantity" | "trade_date" | "price" | "isin" | "insider_name" | "related_entity">;

/** Samme transaksjon (antar samme utsteder; kalleren filtrerer på issuer). Krever type, antall og dato. */
export function sameTransaction(a: TradeLike, b: TradeLike): boolean {
  if (a.quantity == null || b.quantity == null || !a.trade_date || !b.trade_date) return false;
  if (a.trade_type !== b.trade_type || a.quantity !== b.quantity || a.trade_date !== b.trade_date) return false;
  if (a.price != null && b.price != null && Math.abs(a.price - b.price) > 1e-6 * Math.max(1, Math.abs(a.price))) return false;
  const na = normName(a.insider_name ?? a.related_entity), nb = normName(b.insider_name ?? b.related_entity);
  if (na && nb && na !== nb) {
    // samme person kan stå som innsider i den ene og nærstående foretak i den andre; godta hvis ett av navnene matcher
    const ra = normName(a.related_entity), rb = normName(b.related_entity);
    const ia = normName(a.insider_name), ib = normName(b.insider_name);
    if (!((ia && ia === ib) || (ra && ra === rb) || (ia && ia === rb) || (ra && ra === ib))) return false;
  }
  return true;
}
