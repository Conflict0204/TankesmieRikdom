// Supabase Edge Function: henter nye innsidemeldinger fra NewsWeb og lagrer dem i Postgres.
// Kalles av pg_cron (se supabase/cron.sql.example) med header  x-ingest-secret: <INGEST_SECRET>.
//
// Query-parametere (valgfrie):
//   days=3      antall dager bakover (maks 90). Bruk f.eks. days=30 til førstegangs-backfill.
//   category    default 1102 (meldepliktig handel for primærinnsidere)
//   dry=1       ikke skriv til databasen, bare returner hva som ville blitt lagret
import { createClient } from "npm:@supabase/supabase-js@2";

const LIST_API = "https://api3.oslo.oslobors.no/v1/newsreader/list";
const MSG_API = "https://api3.oslo.oslobors.no/v1/newsreader/message";
const MAX_NEW_PER_RUN = 150;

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

// Enkel heuristikk på meldingsteksten. Skal ALDRI presenteres som fasit.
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
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`NewsWeb list HTTP ${res.status}`);
    const j = await res.json();
    if (j?.header?.["http.code"] !== 200) throw new Error(`NewsWeb list: ${j?.header?.["result.text"]}`);
    for (const m of (j.data?.messages ?? []) as ApiMessage[]) all.set(m.messageId, m);
  }
  return [...all.values()];
}

async function fetchBody(messageId: number): Promise<string | null> {
  try {
    const res = await fetch(`${MSG_API}?messageId=${messageId}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const j = await res.json();
    return j?.data?.message?.body ?? null;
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

if (import.meta.main) {
  Deno.serve(async (req) => {
    const secret = Deno.env.get("INGEST_SECRET");
    if (!secret || req.headers.get("x-ingest-secret") !== secret) {
      return new Response("Unauthorized", { status: 401 });
    }
    const p = new URL(req.url).searchParams;
    const days = Math.min(Math.max(Number(p.get("days")) || 3, 1), 90);
    const category = /^\d+$/.test(p.get("category") ?? "") ? p.get("category")! : "1102";
    const dry = p.get("dry") === "1";

    const sb = dry ? null : createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false } },
    );

    let runId: number | null = null;
    if (sb) {
      const { data } = await sb.from("ingest_runs").insert({}).select("id").single();
      runId = data?.id ?? null;
    }

    try {
      const fetched = await listMessages(category, days);

      let existing = new Set<number>();
      if (sb && fetched.length) {
        const { data, error } = await sb.from("insider_messages").select("message_id")
          .in("message_id", fetched.map((m) => m.messageId));
        if (error) throw error;
        existing = new Set((data ?? []).map((r) => r.message_id as number));
      }
      const fresh = fetched
        .filter((m) => !existing.has(m.messageId))
        .sort((a, b) => a.publishedTime.localeCompare(b.publishedTime))
        .slice(0, MAX_NEW_PER_RUN);

      const bodies = await mapLimit(fresh, 5, (m) => fetchBody(m.messageId));
      const rows = fresh.map((m, i) => ({
        message_id: m.messageId,
        news_id: m.newsId ?? null,
        issuer_id: m.issuerId || null,
        issuer_sign: m.issuerSign ?? null,
        issuer_name: m.issuerName ?? null,
        title: m.title,
        category_id: Number(category),
        published_at: m.publishedTime,
        num_attachments: m.numbAttachments ?? 0,
        is_correction: !!m.correctionForMessageId,
        corrects_message: m.correctionForMessageId || null,
        body: bodies[i],
        direction_guess: guessDirection(bodies[i]),
      }));

      if (dry) {
        return json({ dry: true, fetched: fetched.length, would_insert: rows.length,
          sample: rows.slice(0, 3).map((r) => ({ ...r, body: r.body?.slice(0, 200) })) });
      }

      const issuers = new Map<number, { issuer_id: number; sign: string | null; name: string }>();
      for (const m of fresh) {
        if (m.issuerId) issuers.set(m.issuerId, { issuer_id: m.issuerId, sign: m.issuerSign ?? null, name: m.issuerName ?? "" });
      }
      if (issuers.size) {
        const { error } = await sb!.from("issuers").upsert([...issuers.values()], { onConflict: "issuer_id" });
        if (error) throw error;
      }
      if (rows.length) {
        const { error } = await sb!.from("insider_messages").upsert(rows, { onConflict: "message_id", ignoreDuplicates: true });
        if (error) throw error;
      }
      await sb!.from("ingest_runs").update({ finished_at: new Date().toISOString(), fetched: fetched.length, inserted: rows.length }).eq("id", runId!);
      return json({ ok: true, fetched: fetched.length, inserted: rows.length });
    } catch (e) {
      const msg = e instanceof Error ? e.message : JSON.stringify(e);
      console.error("ingest-newsweb error:", msg);
      if (sb && runId) await sb.from("ingest_runs").update({ finished_at: new Date().toISOString(), error: msg }).eq("id", runId);
      return json({ ok: false, error: msg }, 502);
    }
  });
}
