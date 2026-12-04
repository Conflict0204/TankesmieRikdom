// Supabase Edge Function: henter daglige kurser (OHLC) for aktive price_symbols og lagrer i public.prices.
// Kalles av pg_cron (hverdager 17:30/18:30 UTC) med header  x-ingest-secret  (sjekkes via RPC check_ingest_secret).
//
// Query-parametere (alle valgfrie):
//   issuer_id=123   kun dette selskapet (ignorerer «fersk»-hopp)
//   dry=1           ingen skriving til databasen; viser hva som ville blitt hentet (leser fortsatt fra databasen)
//   backfill=1      hent 1 år på nytt (retter også historikk etter splitt/korreksjon)
//   force=1         ikke hopp over symboler som er OK-oppdatert siste 3 timer
// Kilden er byttbar via PriceSource (source.ts). Se README.md for vilkår, kvoter og kjente hull.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { createSource, type PriceBar } from "./source.ts";
import { type PriceStore, runPriceFetch, type SymbolRow } from "./core.ts";

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o, null, 2), { status, headers: { "Content-Type": "application/json" } });

const SIGN_OK = /^[A-Z0-9][A-Z0-9.&-]{0,14}$/;
const PAGE = 1000;

// deno-lint-ignore no-explicit-any
async function selectAll(build: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>) {
  // deno-lint-ignore no-explicit-any
  const out: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/** Sørger for price_symbols-rad (default <sign>.OL, kilde yahoo) for issuers med handler eller i watchlist. */
async function ensureSymbols(sb: SupabaseClient, sourceId: string, dry: boolean) {
  const wanted = new Set<number>();
  for (const r of await selectAll((a, b) => sb.from("insider_trades").select("issuer_id").not("issuer_id", "is", null).range(a, b))) {
    wanted.add(r.issuer_id as number);
  }
  for (const r of await selectAll((a, b) => sb.from("watchlist").select("issuer_id").range(a, b))) {
    wanted.add(r.issuer_id as number);
  }
  const have = new Set<number>(
    (await selectAll((a, b) => sb.from("price_symbols").select("issuer_id").range(a, b))).map((r) => r.issuer_id as number),
  );
  const missing = [...wanted].filter((id) => !have.has(id));
  const created: string[] = [];
  const skippedNoSign: number[] = [];
  const rows: { issuer_id: number; symbol: string; source: string }[] = [];
  for (let i = 0; i < missing.length; i += 200) {
    const chunk = missing.slice(i, i + 200);
    const { data, error } = await sb.from("issuers").select("issuer_id, sign").in("issuer_id", chunk);
    if (error) throw error;
    const sign = new Map<number, string | null>((data ?? []).map((r) => [r.issuer_id as number, r.sign as string | null]));
    for (const id of chunk) {
      const s = (sign.get(id) ?? "").trim().toUpperCase();
      if (!SIGN_OK.test(s)) { skippedNoSign.push(id); continue; }   // mangler/ugyldig ticker: ingen symbol, ingen kurs
      rows.push({ issuer_id: id, symbol: `${s}.OL`, source: sourceId });
      created.push(`${s}.OL`);
    }
  }
  if (!dry && rows.length) {
    const { error } = await sb.from("price_symbols").upsert(rows, { onConflict: "issuer_id", ignoreDuplicates: true });
    if (error) throw error;
  }
  return { wanted: wanted.size, created, skippedNoSign };
}

function makeStore(sb: SupabaseClient): PriceStore {
  return {
    async lastDate(issuerId) {
      const { data, error } = await sb.from("prices").select("trade_date").eq("issuer_id", issuerId)
        .order("trade_date", { ascending: false }).limit(1);
      if (error) throw error;
      return (data?.[0]?.trade_date as string | undefined) ?? null;
    },
    async upsertBars(issuerId, bars: PriceBar[], currency, source) {
      const fetchedAt = new Date().toISOString();
      const rows = bars.map((b) => ({
        issuer_id: issuerId, trade_date: b.date, open: b.open, close: b.close, volume: b.volume,
        currency, source, fetched_at: fetchedAt,
      }));
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await sb.from("prices").upsert(rows.slice(i, i + 500), { onConflict: "issuer_id,trade_date" });
        if (error) throw error;
      }
      return rows.length;
    },
    async markOk(issuerId, nowIso) {
      const { error } = await sb.from("price_symbols")
        .update({ last_ok_at: nowIso, last_error: null, fail_count: 0 }).eq("issuer_id", issuerId);
      if (error) throw error;
    },
    async markError(issuerId, err, failCount, deactivate) {
      const patch: Record<string, unknown> = { last_error: err, fail_count: failCount };
      if (deactivate) patch.active = false;
      const { error } = await sb.from("price_symbols").update(patch).eq("issuer_id", issuerId);
      if (error) console.error("markError feilet:", error.message);
    },
  };
}

Deno.serve(async (req) => {
  const secret = req.headers.get("x-ingest-secret");
  if (!secret) return new Response("Unauthorized", { status: 401 });

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const { data: authorized, error: authErr } = await sb.rpc("check_ingest_secret", { p_secret: secret });
  if (authErr) console.error("check_ingest_secret feilet:", authErr.message);
  if (authorized !== true) return new Response("Unauthorized", { status: 401 });

  const p = new URL(req.url).searchParams;
  const dry = p.get("dry") === "1";
  const backfill = p.get("backfill") === "1";
  const force = p.get("force") === "1";
  const issuerParam = p.get("issuer_id");
  const issuerId = issuerParam && /^\d+$/.test(issuerParam) ? Number(issuerParam) : null;
  if (issuerParam && issuerId === null) return json({ ok: false, error: "issuer_id må være et heltall" }, 400);

  try {
    const source = createSource("yahoo");
    const ensured = await ensureSymbols(sb, source.id, dry);

    let q = sb.from("price_symbols")
      .select("issuer_id, symbol, source, active, last_ok_at, last_error, fail_count")
      .eq("active", true).eq("source", source.id);
    if (issuerId !== null) q = q.eq("issuer_id", issuerId);
    const { data, error } = await q;
    if (error) throw error;
    const symbols = (data ?? []) as SymbolRow[];

    const result = await runPriceFetch(symbols, source, makeStore(sb), {
      backfill, dry, force: force || issuerId !== null,
    });
    return json({
      ok: true, dry, source: source.id, backfill,
      symbols: { wanted_issuers: ensured.wanted, created: ensured.created.length, created_sample: ensured.created.slice(0, 10),
        skipped_missing_sign: ensured.skippedNoSign.length, active: symbols.length },
      ...result,
      errors: result.errors.slice(0, 15),
      dry_sample: result.dry_sample.slice(0, 10),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : JSON.stringify(e);
    console.error("fetch-prices error:", msg);
    return json({ ok: false, error: msg }, 502);
  }
});
