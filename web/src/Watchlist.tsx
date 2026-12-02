import { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabase";
import { dirLabel, fmtDateTime } from "./format";
import type { Activity, Direction, Issuer, Message } from "./types";

interface Props {
  watch: Set<number>;
  toggleWatch: (issuerId: number, name: string) => void;
}

type MonthPoint = { key: string; label: string; total: number; buy: number; sell: number };

function lastMonths(n: number): MonthPoint[] {
  const out: MonthPoint[] = [];
  const d = new Date();
  d.setDate(1);
  for (let i = n - 1; i >= 0; i--) {
    const x = new Date(d.getFullYear(), d.getMonth() - i, 1);
    const key = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}`;
    out.push({ key, label: x.toLocaleDateString("nb-NO", { month: "short" }), total: 0, buy: 0, sell: 0 });
  }
  return out;
}

function MonthlyChart({ points }: { points: MonthPoint[] }) {
  const max = Math.max(1, ...points.map((p) => p.total));
  const w = 360, h = 120, bw = w / points.length;
  return (
    <svg viewBox={`0 0 ${w} ${h + 18}`} width="100%" role="img" aria-label="Meldinger per måned siste 12 måneder">
      {points.map((p, i) => {
        const bh = (p.total / max) * h;
        return (
          <g key={p.key}>
            <rect x={i * bw + 3} y={h - bh} width={bw - 6} height={bh} rx={2} fill="#6786AF">
              <title>{`${p.key}: ${p.total} meldinger`}</title>
            </rect>
            {p.total > 0 && <text x={i * bw + bw / 2} y={h - bh - 3} fontSize="9" textAnchor="middle" fill="#BCBCBC">{p.total}</text>}
            <text x={i * bw + bw / 2} y={h + 12} fontSize="9" textAnchor="middle" fill="#BCBCBC">{p.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Detail({ issuer }: { issuer: Activity }) {
  const [msgs, setMsgs] = useState<Pick<Message, "message_id" | "title" | "published_at" | "direction_guess" | "url">[]>([]);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancel = false;
    setErr(null);
    const since = new Date(Date.now() - 365 * 86_400_000).toISOString();
    supabase
      .from("insider_messages")
      .select("message_id,title,published_at,direction_guess,url")
      .eq("issuer_id", issuer.issuer_id)
      .gte("published_at", since)
      .order("published_at", { ascending: false })
      .limit(1000)
      .then(({ data, error }) => {
        if (cancel) return;
        if (error) setErr("Kunne ikke hente detaljer.");
        else setMsgs((data ?? []) as typeof msgs);
      });
    return () => { cancel = true; };
  }, [issuer.issuer_id]);

  const points = useMemo(() => {
    const pts = lastMonths(12);
    const idx = new Map(pts.map((p) => [p.key, p]));
    for (const m of msgs) {
      const d = new Date(m.published_at);
      const p = idx.get(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
      if (!p) continue;
      p.total++;
      if (m.direction_guess === "buy") p.buy++;
      if (m.direction_guess === "sell") p.sell++;
    }
    return pts;
  }, [msgs]);

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>{issuer.sign} – {issuer.name}</h3>
      {err && <p className="err">{err}</p>}
      <MonthlyChart points={points} />
      <p className="muted">Antall innsidemeldinger per måned (inkl. korrigeringer).</p>
      <div className="scroll-x">
        <table>
          <tbody>
            {msgs.slice(0, 15).map((m) => (
              <tr key={m.message_id}>
                <td className="muted">{fmtDateTime(m.published_at)}</td>
                <td>{m.title}{" "}
                  {m.direction_guess && m.direction_guess !== "unclear" && (
                    <span className={"tag " + m.direction_guess}>{dirLabel[m.direction_guess as Direction]}</span>
                  )}
                </td>
                <td><a href={m.url} target="_blank" rel="noopener noreferrer">↗</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function Watchlist({ watch, toggleWatch }: Props) {
  const [acts, setActs] = useState<Activity[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Issuer[]>([]);
  const ids = useMemo(() => [...watch], [watch]);

  useEffect(() => {
    let cancel = false;
    if (ids.length === 0) { setActs([]); return; }
    supabase.from("issuer_activity").select("*").in("issuer_id", ids)
      .then(({ data, error }) => {
        if (cancel) return;
        if (error) setErr("Kunne ikke hente analyse.");
        else setActs(((data ?? []) as Activity[]).sort((a, b) => b.msgs_90d - a.msgs_90d));
      });
    return () => { cancel = true; };
  }, [ids]);

  useEffect(() => {
    const s = q.trim().replace(/[%,()]/g, "");
    if (s.length < 2) { setHits([]); return; }
    let cancel = false;
    const t = setTimeout(() => {
      supabase.from("issuers").select("issuer_id,sign,name")
        .or(`sign.ilike.%${s}%,name.ilike.%${s}%`).limit(8)
        .then(({ data }) => { if (!cancel) setHits((data ?? []) as Issuer[]); });
    }, 250);
    return () => { cancel = true; clearTimeout(t); };
  }, [q]);

  const selected = acts.find((a) => a.issuer_id === sel) ?? null;

  return (
    <section>
      <div className="row" style={{ position: "relative" }}>
        <input placeholder="Legg til aksje (ticker eller navn)" value={q} onChange={(e) => setQ(e.target.value)} />
        {hits.length > 0 && (
          <div className="card" style={{ position: "absolute", top: 44, zIndex: 5, minWidth: 280 }}>
            {hits.map((h) => (
              <div key={h.issuer_id}>
                <button className="link" onClick={() => { if (!watch.has(h.issuer_id)) toggleWatch(h.issuer_id, h.name); setQ(""); }}>
                  {watch.has(h.issuer_id) ? "★" : "☆"} {h.sign} – {h.name}
                </button>
              </div>
            ))}
          </div>
        )}
        <span className="muted">Kun selskaper med innsidemeldinger i databasen kan velges.</span>
      </div>
      {err && <p className="err">{err}</p>}
      {watch.size === 0 && <p className="muted">Ingen valgte aksjer ennå. Bruk ☆ i meldingslisten eller søk over.</p>}
      <div className="grid2">
        <div className="scroll-x">
          {acts.length > 0 && (
            <table>
              <thead>
                <tr><th>Aksje</th><th className="num">30 d</th><th className="num">90 d</th><th className="num">12 mnd</th><th className="num" title="Antatt (heuristikk)">K/S 90 d</th><th>Siste</th><th></th></tr>
              </thead>
              <tbody>
                {acts.map((a) => (
                  <tr key={a.issuer_id} className={a.issuer_id === sel ? "sel" : ""} onClick={() => setSel(a.issuer_id)} style={{ cursor: "pointer" }}>
                    <td><strong>{a.sign}</strong> <span className="muted">{a.name}</span></td>
                    <td className="num">{a.msgs_30d}</td>
                    <td className="num">{a.msgs_90d}</td>
                    <td className="num">{a.msgs_365d}</td>
                    <td className="num">{a.buy_guess_90d}/{a.sell_guess_90d}</td>
                    <td className="muted">{fmtDateTime(a.last_message_at)}</td>
                    <td><button className="link" onClick={(e) => { e.stopPropagation(); toggleWatch(a.issuer_id, a.name); if (sel === a.issuer_id) setSel(null); }}>Fjern</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div>{selected ? <Detail issuer={selected} /> : acts.length > 0 && <p className="muted">Velg en aksje for detaljer.</p>}</div>
      </div>
      <p className="muted warn">
        K/S er en automatisk gjetning fra meldingsteksten (kjøp/salg) og kan være feil – også tildeling, opsjoner og lån kan se ut som handel.
        Les alltid selve meldingen i NewsWeb. Dette er et analyseverktøy, ikke finansiell rådgivning.
      </p>
    </section>
  );
}
