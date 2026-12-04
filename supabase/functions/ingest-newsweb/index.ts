// Supabase Edge Function: henter nye innsidemeldinger fra NewsWeb, lagrer dem og parser handlene (KRT-1500 m.m.).
// Kalles av pg_cron med header  x-ingest-secret: <hemmelighet>  (verifisert via RPC check_ingest_secret, se docs/contract.md).
//
// Query-parametere (valgfrie), se README.md for detaljer:
//   days=3        antall dager bakover for listing (maks 90)
//   category      default 1102
//   dry=1         ikke skriv til databasen; returner hva som ville blitt lagret/parset
//   reparse=1     sett lagrede meldinger siste `days` dager til parse_status='pending' og parse dem på nytt (backfill). Resten tas ved neste kall.
//   limit=N       maks meldinger som parses per kall (default 20, maks 60; Edge Functions har kort CPU-budsjett)
//   budget_ms=N   veggtidsbudsjett for parsing (default 40000, maks 100000)
import { createClient } from "@supabase/supabase-js";
import { extractText, getDocumentProxy } from "unpdf";
import { parseMessage } from "../_shared/parse.ts";
import type { MessageParse } from "../_shared/parse.ts";
import { planReconciliation } from "../_shared/reconcile.ts";
import type { ReconMessage, ReconTrade } from "../_shared/reconcile.ts";

const API = "https://api3.oslo.oslobors.no/v1/newsreader";
const LIST_API = `${API}/list`;
const MSG_API = `${API}/message`;
const ATT_API = `${API}/attachment`;
const MAX_NEW_PER_RUN = 150;
const MAX_ATTACHMENTS = 8;
const MAX_PDF_BYTES = 3 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const EXTRACT_TIMEOUT_MS = 10_000;
const MAX_PARSE_ATTEMPTS = 4;

interface ApiMessage {
  messageId: number;
  newsId?: number;
  title: string;
  category?: { id: number }[];
  issuerId?: number;
  issuerSign?: string;
  issuerName?: string;
  publishedTime: string;
  numbAttachments?: number;
  correctionForMessageId?: number;
}

interface MessageDetail {
  body: string | null;
  attachments: { id: number; name: string }[];
}

interface StoredMessage {
  message_id: number;
  issuer_id: number | null;
  issuer_name: string | null;
  title: string;
  published_at: string;
  num_attachments: number;
  is_correction: boolean;
  corrects_message: number | null;
  body: string | null;
  parse_attempts: number;
}

// Enkel heuristikk på meldingsteksten. Skal ALDRI presenteres som fasit. (Reserve når parseren ikke finner noe.)
export function guessDirection(body: string | null): "buy" | "sell" | "unclear" {
  if (!body) return "unclear";
  const t = body.toLowerCase();
  const buy = /\b(acquir\w*|purchas\w*|bought|buy|subscri\w*|kjøp\w*|erverv\w*|tegn\w*)\b/.test(t);
  const sell = /\b(sold|sale|selling|dispos\w*|solgt|salg\w*|avhend\w*)\b/.test(t);
  if (buy && !sell) return "buy";
  if (sell && !buy) return "sell";
  return "unclear";
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o, null, 2), { status, headers: { "Content-Type": "application/json" } });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e));

async function listMessages(category: string, days: number): Promise<ApiMessage[]> {
  const all = new Map<number, ApiMessage>();
  const now = Date.now();
  // Hent i 7-dagers biter slik at vi ikke treffer eventuelle tak i API-et.
  for (let off = 0; off < days; off += 7) {
    const from = new Date(now - Math.min(off + 7, days) * 86_400_000);
    const to = new Date(now - off * 86_400_000 + 86_400_000);
    const res = await fetch(LIST_API, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ category, fromDate: isoDate(from), toDate: isoDate(to) }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`NewsWeb list HTTP ${res.status}`);
    const j = await res.json();
    if (j?.header?.["http.code"] !== 200) throw new Error(`NewsWeb list: ${j?.header?.["result.text"]}`);
    for (const m of (j.data?.messages ?? []) as ApiMessage[]) all.set(m.messageId, m);
  }
  return [...all.values()];
}

async function fetchDetail(messageId: number): Promise<MessageDetail | null> {
  try {
    const res = await fetch(`${MSG_API}?messageId=${messageId}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const j = await res.json();
    const m = j?.data?.message;
    if (!m) return null;
    return {
      body: m.body ?? null,
      attachments: ((m.attachments ?? []) as { id: number; name: string }[]).map((a) => ({ id: a.id, name: String(a.name ?? "") })),
    };
  } catch {
    return null;
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  }));
  return out;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what}: timeout`)), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

interface AttachmentResult {
  texts: { name: string; text: string | null }[];
  /** Nettverks-/tidsavbrudd som er verdt et nytt forsøk. */
  transientFailures: number;
  notes: string[];
}

/** Laster ned og ekstraherer tekst fra PDF-vedlegg. Ett dårlig vedlegg stopper aldri de andre. */
async function loadAttachments(messageId: number, atts: { id: number; name: string }[]): Promise<AttachmentResult> {
  const res: AttachmentResult = { texts: [], transientFailures: 0, notes: [] };
  const list = atts.slice(0, MAX_ATTACHMENTS);
  if (atts.length > MAX_ATTACHMENTS) res.notes.push(`${atts.length - MAX_ATTACHMENTS} vedlegg over grensen på ${MAX_ATTACHMENTS} hoppet over`);
  const out = await mapLimit(list, 4, async (a) => {
    const label = `vedlegg ${a.id}`;
    try {
      if (!/\.pdf$/i.test(a.name)) return { name: a.name, text: null, note: `${label}: ikke PDF` };
      const r = await fetch(`${ATT_API}?messageId=${messageId}&attachmentId=${a.id}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!r.ok) {
        if (r.status >= 500 || r.status === 429) res.transientFailures++;
        return { name: a.name, text: null, note: `${label}: HTTP ${r.status}` };
      }
      const len = Number(r.headers.get("content-length") ?? 0);
      if (len > MAX_PDF_BYTES) { await r.body?.cancel(); return { name: a.name, text: null, note: `${label}: for stor (${len} byte)` }; }
      const buf = new Uint8Array(await r.arrayBuffer());
      if (buf.byteLength > MAX_PDF_BYTES) return { name: a.name, text: null, note: `${label}: for stor (${buf.byteLength} byte)` };
      const text = await withTimeout((async () => {
        const pdf = await getDocumentProxy(buf);
        const { text } = await extractText(pdf, { mergePages: true });
        return text as string;
      })(), EXTRACT_TIMEOUT_MS, `${label} tekstuttrekk`);
      return { name: a.name, text, note: null as string | null };
    } catch (e) {
      const m = errMsg(e);
      if (/timeout|abort|network|fetch failed|connection/i.test(m)) res.transientFailures++;
      return { name: a.name, text: null, note: `${label}: ${m.slice(0, 120)}` };
    }
  });
  for (const o of out) {
    res.texts.push({ name: o.name, text: o.text });
    if (o.note) res.notes.push(o.note);
  }
  return res;
}

interface Outcome {
  message_id: number;
  status: "parsed" | "no_trades" | "failed";
  error: string | null;
  parse: MessageParse | null;
  trades: number;
}

async function parseOne(m: StoredMessage, detailCache: Map<number, MessageDetail>): Promise<{ outcome: Outcome; body: string | null }> {
  try {
    let detail: MessageDetail | null = detailCache.get(m.message_id) ?? null;
    let body = m.body;
    let atts: AttachmentResult = { texts: [], transientFailures: 0, notes: [] };
    if (m.num_attachments > 0) {
      if (!detail) detail = await fetchDetail(m.message_id);
      if (!detail) return { outcome: { message_id: m.message_id, status: "failed", error: "Kunne ikke hente meldingsdetaljer fra NewsWeb", parse: null, trades: 0 }, body };
      if (detail.body != null) body = detail.body;
      atts = await loadAttachments(m.message_id, detail.attachments);
    }
    const parse = parseMessage({
      title: m.title, body, publishedAt: m.published_at, issuerName: m.issuer_name, isCorrection: m.is_correction,
      attachments: atts.texts,
    });
    const notes = [...(parse.note ? [parse.note] : []), ...atts.notes].join("; ").slice(0, 500) || null;
    if (parse.status === "parsed") return { outcome: { message_id: m.message_id, status: "parsed", error: atts.notes.length ? notes : null, parse, trades: parse.trades.length }, body };
    // ingen handler: forsøk igjen hvis vedlegg feilet midlertidig
    if (atts.transientFailures > 0) return { outcome: { message_id: m.message_id, status: "failed", error: notes, parse, trades: 0 }, body };
    return { outcome: { message_id: m.message_id, status: "no_trades", error: notes, parse, trades: 0 }, body };
  } catch (e) {
    return { outcome: { message_id: m.message_id, status: "failed", error: `parser: ${errMsg(e).slice(0, 300)}`, parse: null, trades: 0 }, body: m.body };
  }
}

// deno-lint-ignore no-explicit-any
type Sb = any;

async function persistOutcome(sb: Sb, m: StoredMessage, o: Outcome, body: string | null): Promise<void> {
  const trades = o.parse?.trades ?? [];
  if (o.status === "parsed" && trades.length) {
    const rows = trades.map((t) => ({ ...t, message_id: m.message_id, issuer_id: m.issuer_id }));
    const { error } = await sb.from("insider_trades").upsert(rows, { onConflict: "message_id,seq" });
    if (error) throw error;
    const { error: e2 } = await sb.from("insider_trades").delete().eq("message_id", m.message_id).gt("seq", trades.length);
    if (e2) throw e2;
  } else if (o.status !== "failed") {
    // ingen handler: fjern eventuelle gamle rader fra tidligere parsing
    const { error } = await sb.from("insider_trades").delete().eq("message_id", m.message_id);
    if (error) throw error;
  }
  const patch: Record<string, unknown> = {
    parse_status: o.status, parse_attempts: m.parse_attempts + 1, parse_error: o.error,
  };
  if (body != null && body !== m.body) patch.body = body;
  const { error } = await sb.from("insider_messages").update(patch).eq("message_id", m.message_id);
  if (error) throw error;
}

/**
 * Hindrer dobbelttelling:
 *  - en korrigeringsmelding med handler erstatter opprinnelig melding (originalens handler slettes, parse_status='no_trades'),
 *  - samme transaksjon i flere meldinger (norsk/engelsk versjon) beholdes kun i den eldste.
 */
async function reconcile(sb: Sb, processed: number[]): Promise<{ deleted: number; flagged: number }> {
  if (!processed.length) return { deleted: 0, flagged: 0 };
  const ids = new Set(processed);
  const mcols = "message_id, issuer_id, published_at, corrects_message";
  const { data: base, error: e1 } = await sb.from("insider_messages").select(mcols).in("message_id", processed);
  if (e1) throw e1;
  for (const m of base ?? []) if (m.corrects_message) ids.add(m.corrects_message);
  const { data: correctors, error: e2 } = await sb.from("insider_messages").select(mcols).in("corrects_message", processed);
  if (e2) throw e2;
  for (const m of correctors ?? []) ids.add(m.message_id);

  // kandidater for duplikater: handler hos samme utsteder på samme dato
  const { data: mine, error: e3 } = await sb.from("insider_trades").select("issuer_id, trade_date").in("message_id", processed);
  if (e3) throw e3;
  const issuers = [...new Set((mine ?? []).map((t: { issuer_id: number | null }) => t.issuer_id).filter((x: number | null) => x != null))];
  const dates = [...new Set((mine ?? []).map((t: { trade_date: string | null }) => t.trade_date).filter(Boolean))];
  if (issuers.length && dates.length) {
    const { data: near, error: e4 } = await sb.from("insider_trades").select("message_id").in("issuer_id", issuers).in("trade_date", dates);
    if (e4) throw e4;
    for (const t of near ?? []) ids.add(t.message_id);
  }

  const all = [...ids];
  const { data: msgs, error: e5 } = await sb.from("insider_messages").select(mcols).in("message_id", all);
  if (e5) throw e5;
  const { data: trs, error: e6 } = await sb.from("insider_trades")
    .select("message_id, seq, trade_type, quantity, trade_date, price, isin, insider_name, related_entity").in("message_id", all);
  if (e6) throw e6;
  const norm = (t: Record<string, unknown>) => ({ ...t, quantity: t.quantity == null ? null : Number(t.quantity), price: t.price == null ? null : Number(t.price) });
  const plan = planReconciliation(msgs as ReconMessage[], (trs ?? []).map(norm) as unknown as ReconTrade[]);
  const byMsg = new Map<number, number[]>();
  for (const d of plan.deleteTrades) byMsg.set(d.message_id, [...(byMsg.get(d.message_id) ?? []), d.seq]);
  for (const [mid, seqs] of byMsg) {
    const { error } = await sb.from("insider_trades").delete().eq("message_id", mid).in("seq", seqs);
    if (error) throw error;
  }
  for (const n of plan.noTrades) {
    const { error } = await sb.from("insider_messages").update({ parse_status: "no_trades", parse_error: n.reason }).eq("message_id", n.message_id);
    if (error) throw error;
  }
  return { deleted: plan.deleteTrades.length, flagged: plan.noTrades.length };
}

/** Selve forespørselshåndteringen; `sb` injiseres slik at flyten kan testes mot en minnebasert fake. */
export async function handle(req: Request, sb: Sb): Promise<Response> {
  // Autentisering: hemmeligheten ligger i Vault og sjekkes av databasen (docs/contract.md).
  const secret = req.headers.get("x-ingest-secret");
  if (!secret) return new Response("Unauthorized", { status: 401 });
  const { data: ok, error: authErr } = await sb.rpc("check_ingest_secret", { p_secret: secret });
  if (authErr) { console.error("check_ingest_secret feilet:", authErr.message); return new Response("Auth check failed", { status: 500 }); }
  if (ok !== true) return new Response("Unauthorized", { status: 401 });

  const t0 = performance.now();
  const p = new URL(req.url).searchParams;
  const days = Math.min(Math.max(Number(p.get("days")) || 3, 1), 90);
  const category = /^\d+$/.test(p.get("category") ?? "") ? p.get("category")! : "1102";
  const dry = p.get("dry") === "1";
  const reparse = p.get("reparse") === "1";
  const limit = Math.min(Math.max(Number(p.get("limit")) || 20, 1), 60);
  const budgetMs = Math.min(Math.max(Number(p.get("budget_ms")) || 40_000, 5_000), 100_000);

  let runId: number | null = null;
  if (!dry) {
    const { data } = await sb.from("ingest_runs").insert({}).select("id").single();
    runId = data?.id ?? null;
  }

  let fetched = 0, inserted = 0;
  const detailCache = new Map<number, MessageDetail>();
  try {
    // 1) nye meldinger (hoppes over ved reparse)
    if (!reparse) {
      const list = await listMessages(category, days);
      fetched = list.length;
      const { data: ex, error } = list.length
        ? await sb.from("insider_messages").select("message_id").in("message_id", list.map((m) => m.messageId))
        : { data: [], error: null };
      if (error) throw error;
      const existing = new Set((ex ?? []).map((r: { message_id: number }) => r.message_id));
      const fresh = list.filter((m) => !existing.has(m.messageId))
        .sort((a, b) => a.publishedTime.localeCompare(b.publishedTime)).slice(0, MAX_NEW_PER_RUN);
      const details = await mapLimit(fresh, 5, (m) => fetchDetail(m.messageId));
      fresh.forEach((m, i) => { const d = details[i]; if (d) detailCache.set(m.messageId, d); });
      const rows = fresh.map((m, i) => ({
        message_id: m.messageId, news_id: m.newsId ?? null, issuer_id: m.issuerId || null,
        issuer_sign: m.issuerSign ?? null, issuer_name: m.issuerName ?? null, title: m.title,
        category_id: Number(category), published_at: m.publishedTime, num_attachments: m.numbAttachments ?? 0,
        is_correction: !!m.correctionForMessageId, corrects_message: m.correctionForMessageId || null,
        body: details[i]?.body ?? null, direction_guess: guessDirection(details[i]?.body ?? null),
      }));
      if (!dry) {
        const issuers = new Map<number, { issuer_id: number; sign: string | null; name: string }>();
        for (const m of fresh) if (m.issuerId) issuers.set(m.issuerId, { issuer_id: m.issuerId, sign: m.issuerSign ?? null, name: m.issuerName ?? "" });
        if (issuers.size) {
          const { error: e } = await sb.from("issuers").upsert([...issuers.values()], { onConflict: "issuer_id" });
          if (e) throw e;
        }
        if (rows.length) {
          const { error: e } = await sb.from("insider_messages").upsert(rows, { onConflict: "message_id", ignoreDuplicates: true });
          if (e) throw e;
        }
      }
      inserted = rows.length;
      if (dry) {
        // tørrkjøring: parse de ferske meldingene uten å lagre
        const stored: StoredMessage[] = rows.slice(-limit).map((r) => ({
          message_id: r.message_id, issuer_id: r.issuer_id, issuer_name: r.issuer_name, title: r.title, published_at: r.published_at,
          num_attachments: r.num_attachments, is_correction: r.is_correction, corrects_message: r.corrects_message, body: r.body, parse_attempts: 0,
        }));
        return json(await dryRun(stored, detailCache, t0, budgetMs, { dry: true, fetched, would_insert: rows.length }));
      }
    }

    // 2) velg meldinger som skal parses
    const cols = "message_id, issuer_id, issuer_name, title, published_at, num_attachments, is_correction, corrects_message, body, parse_attempts";
    if (reparse && !dry) {
      const since = new Date(Date.now() - days * 86_400_000).toISOString();
      const { error } = await sb.from("insider_messages").update({ parse_status: "pending", parse_attempts: 0, parse_error: null }).gte("published_at", since);
      if (error) throw error;
    }
    let q = sb.from("insider_messages").select(cols);
    if (dry && reparse) {
      const since = new Date(Date.now() - days * 86_400_000).toISOString();
      q = q.gte("published_at", since);
    } else {
      q = q.or(`parse_status.eq.pending,and(parse_status.eq.failed,parse_attempts.lt.${MAX_PARSE_ATTEMPTS})`);
    }
    const { data: cand, error: cErr } = await q.order("published_at", { ascending: false }).limit(limit);
    if (cErr) throw cErr;
    const candidates = (cand ?? []) as StoredMessage[];
    if (dry) return json(await dryRun(candidates, detailCache, t0, budgetMs, { dry: true, reparse, fetched: 0 }));

    // 3) parse, med tidsbudsjett
    const outcomes: Outcome[] = [];
    const processed: number[] = [];
    let tradeCount = 0, persistErrors = 0;
    for (const m of candidates) {
      if (performance.now() - t0 > budgetMs) break;
      const { outcome, body } = await parseOne(m, detailCache);
      try {
        await persistOutcome(sb, m, outcome, body);
        processed.push(m.message_id);
        tradeCount += outcome.trades;
      } catch (e) {
        persistErrors++;
        outcome.status = "failed"; outcome.error = `lagring: ${errMsg(e).slice(0, 200)}`;
        await sb.from("insider_messages").update({ parse_status: "failed", parse_attempts: m.parse_attempts + 1, parse_error: outcome.error }).eq("message_id", m.message_id);
      }
      outcomes.push(outcome);
    }

    // 4) korrigeringer og dubletter
    let rec = { deleted: 0, flagged: 0 };
    try { rec = await reconcile(sb, processed); } catch (e) { console.error("reconcile feilet:", errMsg(e)); }

    const { count: remaining } = await sb.from("insider_messages").select("message_id", { count: "exact", head: true })
      .or(`parse_status.eq.pending,and(parse_status.eq.failed,parse_attempts.lt.${MAX_PARSE_ATTEMPTS})`);
    const counts = { parsed: 0, no_trades: 0, failed: 0 };
    for (const o of outcomes) counts[o.status]++;
    const elapsed = Math.round(performance.now() - t0);
    const fin = { finished_at: new Date().toISOString(), fetched, inserted };
    let u = await sb.from("ingest_runs").update({ ...fin, parsed: counts.parsed, parse_failed: counts.failed }).eq("id", runId!);
    if (u.error) u = await sb.from("ingest_runs").update(fin).eq("id", runId!); // migrasjon ...0003 ikke kjørt ennå
    return json({
      ok: true, fetched, inserted, parsed_messages: outcomes.length, ...counts, trades_upserted: tradeCount,
      reconciled: rec, persist_errors: persistErrors, remaining_pending: remaining ?? null, elapsed_ms: elapsed,
      budget_exhausted: outcomes.length < candidates.length,
      failures: outcomes.filter((o) => o.status === "failed").slice(0, 10).map((o) => ({ message_id: o.message_id, error: o.error })),
    });
  } catch (e) {
    const msg = errMsg(e);
    console.error("ingest-newsweb error:", msg);
    if (runId) await sb.from("ingest_runs").update({ finished_at: new Date().toISOString(), error: msg }).eq("id", runId);
    return json({ ok: false, error: msg }, 502);
  }
}

if (import.meta.main) {
  Deno.serve((req) =>
    handle(req, createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } }))
  );
}

async function dryRun(msgs: StoredMessage[], cache: Map<number, MessageDetail>, t0: number, budgetMs: number, extra: Record<string, unknown>) {
  const results: unknown[] = [];
  for (const m of msgs) {
    if (performance.now() - t0 > budgetMs) break;
    const { outcome } = await parseOne(m, cache);
    results.push({
      message_id: m.message_id, title: m.title, status: outcome.status, error: outcome.error, used: outcome.parse?.used ?? null,
      trades: (outcome.parse?.trades ?? []).slice(0, 5),
    });
  }
  return { ...extra, parsed_messages: results.length, results, elapsed_ms: Math.round(performance.now() - t0) };
}
