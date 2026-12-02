// Supabase Edge Function: RSS 2.0-feed fra Oslo Børs NewsWeb.
// Bruk: https://<prosjekt>.supabase.co/functions/v1/newsweb-rss?category=1102&issuer=AKER&days=7&limit=50&token=<FEED_TOKEN>
//
// Parametere (alle valgfrie):
//   category  NewsWeb-kategori-ID (default 1102 = Meldepliktig handel for primærinnsidere)
//   issuer    utsteder-ticker, f.eks. AKER
//   days      antall dager bakover (default 7, maks 90)
//   limit     maks antall elementer (default 50, maks 200)
//   lang      "en" (default) eller "no" for kategorinavn
//   token     må matche env FEED_TOKEN hvis den er satt

const API = "https://api3.oslo.oslobors.no/v1/newsreader/list";
const MESSAGE_URL = "https://newsweb.oslobors.no/message/";

interface NewsMessage {
  messageId: number;
  title: string;
  category: { id: number; category_no: string; category_en: string }[];
  issuerSign: string;
  issuerName: string;
  publishedTime: string;
  numbAttachments: number;
  correctionForMessageId?: number;
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const clamp = (v: string | null, def: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : def;
};

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const p = url.searchParams;

  const secret = Deno.env.get("FEED_TOKEN");
  if (secret && p.get("token") !== secret) {
    return new Response("Unauthorized", { status: 401 });
  }

  const category = p.get("category") ?? "1102";
  if (!/^\d+$/.test(category)) return new Response("Bad category", { status: 400 });
  const issuer = (p.get("issuer") ?? "").trim();
  if (issuer && !/^[A-Za-z0-9.\-]{1,12}$/.test(issuer)) {
    return new Response("Bad issuer", { status: 400 });
  }
  const days = clamp(p.get("days"), 7, 90);
  const limit = clamp(p.get("limit"), 50, 200);
  const lang = p.get("lang") === "no" ? "no" : "en";

  const now = new Date();
  const from = new Date(now.getTime() - days * 86_400_000);
  const body = new URLSearchParams({
    category,
    fromDate: isoDate(from),
    toDate: isoDate(new Date(now.getTime() + 86_400_000)),
  });
  if (issuer) body.set("issuer", issuer);

  let messages: NewsMessage[];
  try {
    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`NewsWeb HTTP ${res.status}`);
    const json = await res.json();
    if (json?.header?.["http.code"] !== 200) {
      throw new Error(`NewsWeb: ${json?.header?.["result.text"] ?? "unknown error"}`);
    }
    messages = json.data?.messages ?? [];
  } catch (e) {
    console.error("newsweb-rss upstream error:", e);
    return new Response("Upstream error", { status: 502 });
  }

  messages = messages
    .filter((m) => m.messageId && m.publishedTime)
    .sort((a, b) => b.publishedTime.localeCompare(a.publishedTime))
    .slice(0, limit);

  const items = messages.map((m) => {
    const cat = m.category?.[0];
    const catName = cat ? (lang === "no" ? cat.category_no : cat.category_en) : "";
    const link = MESSAGE_URL + m.messageId;
    const title = `${m.issuerSign ? m.issuerSign + ": " : ""}${m.title}`;
    const desc = [
      m.issuerName,
      catName,
      m.numbAttachments ? `${m.numbAttachments} vedlegg` : "",
      m.correctionForMessageId ? "Korrigering" : "",
    ].filter(Boolean).join(" · ");
    return `    <item>
      <title>${esc(title)}</title>
      <link>${esc(link)}</link>
      <guid isPermaLink="false">newsweb-${m.messageId}</guid>
      <pubDate>${new Date(m.publishedTime).toUTCString()}</pubDate>
      ${catName ? `<category>${esc(catName)}</category>` : ""}
      <description>${esc(desc)}</description>
    </item>`;
  }).join("\n");

  const feedTitle = `NewsWeb${issuer ? " – " + issuer : ""} (kategori ${category})`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${esc(feedTitle)}</title>
    <link>https://newsweb.oslobors.no/</link>
    <description>Uoffisiell RSS-feed fra Oslo Børs NewsWeb</description>
    <language>${lang === "no" ? "nb" : "en"}</language>
    <lastBuildDate>${now.toUTCString()}</lastBuildDate>
    <atom:link href="${esc(url.origin + url.pathname)}" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;

  return new Response(xml, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
});
