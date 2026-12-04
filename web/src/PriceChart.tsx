import { useEffect, useMemo, useRef, useState } from "react";
import { fmtDate, fmtDateShort, fmtMonthYear, fmtNum, tradeTypeLabel } from "./format";
import type { PricePoint, TradeSignal } from "./types";

const ML = 52, MR = 14, MT = 14, MB = 26;
const RANGES = [{ id: 180, label: "6 mnd" }, { id: 365, label: "1 år" }, { id: 730, label: "2 år" }] as const;

const ms = (d: string) => Date.parse(d + "T12:00:00Z");

interface Marker { t: TradeSignal; x: number; y: number; buy: boolean }

export default function PriceChart({ prices, trades, name }: { prices: PricePoint[]; trades: TradeSignal[]; name: string }) {
  const [range, setRange] = useState<number>(365);
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  // Tegn grafen i faktisk bredde (1 enhet = 1 CSS-px) slik at tekst og markører er lesbare på mobil.
  const [size, setSize] = useState({ W: 800, H: 300 });
  const { W, H } = size;
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const w = Math.round(Math.min(Math.max(el.clientWidth, 280), 1000));
      setSize((p) => (p.W === w ? p : { W: w, H: w < 520 ? 240 : 300 }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pts = useMemo(() => {
    if (prices.length === 0) return [];
    const last = ms(prices[prices.length - 1].trade_date);
    return prices.filter((p) => ms(p.trade_date) >= last - range * 86_400_000);
  }, [prices, range]);

  const geo = useMemo(() => {
    if (pts.length < 2) return null;
    const x0 = ms(pts[0].trade_date), x1 = ms(pts[pts.length - 1].trade_date);
    const lo = Math.min(...pts.map((p) => p.close)), hi = Math.max(...pts.map((p) => p.close));
    const pad = (hi - lo || hi * 0.1 || 1) * 0.12;
    const y0 = lo - pad, y1 = hi + pad;
    const sx = (t: number) => ML + ((t - x0) / (x1 - x0 || 1)) * (W - ML - MR);
    const sy = (v: number) => MT + (1 - (v - y0) / (y1 - y0)) * (H - MT - MB);
    return { x0, x1, y0, y1, sx, sy };
  }, [pts, W, H]);

  const markers: Marker[] = useMemo(() => {
    if (!geo) return [];
    const out: Marker[] = [];
    for (const t of trades) {
      if ((t.trade_type !== "buy" && t.trade_type !== "sell") || !t.trade_date) continue;
      const tm = ms(t.trade_date);
      if (tm < geo.x0 || tm > geo.x1 + 86_400_000) continue;
      // siste kurs på eller før handelsdato
      let lo = 0, hi = pts.length - 1, idx = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (ms(pts[mid].trade_date) <= tm) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
      if (idx < 0) continue;
      out.push({ t, x: geo.sx(ms(pts[idx].trade_date)), y: geo.sy(pts[idx].close), buy: t.trade_type === "buy" });
    }
    return out;
  }, [geo, trades, pts]);

  if (!geo) return null;
  const { sx, sy } = geo;
  const line = pts.map((p, i) => `${i === 0 ? "M" : "L"}${sx(ms(p.trade_date)).toFixed(1)},${sy(p.close).toFixed(1)}`).join("");
  const yTicks = Array.from({ length: 5 }, (_, i) => geo.y0 + ((geo.y1 - geo.y0) * i) / 4);
  const nx = W < 520 ? 3 : 5;
  const xTicks = Array.from({ length: nx }, (_, i) => geo.x0 + ((geo.x1 - geo.x0) * i) / (nx - 1));
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

  function nearest(clientX: number): number {
    const r = svgRef.current!.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * W;
    const t = geo!.x0 + ((x - ML) / (W - ML - MR)) * (geo!.x1 - geo!.x0);
    let lo = 0, hi = pts.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ms(pts[mid].trade_date) < t) lo = mid + 1; else hi = mid; }
    if (lo > 0 && Math.abs(ms(pts[lo - 1].trade_date) - t) < Math.abs(ms(pts[lo].trade_date) - t)) lo--;
    return lo;
  }

  const hp = hover != null ? pts[hover] : null;
  const hx = hp ? sx(ms(hp.trade_date)) : 0;
  const hy = hp ? sy(hp.close) : 0;
  const hTrades = hp ? markers.filter((m) => m.t.trade_date === hp.trade_date) : [];
  const tipLeft = hp ? (hx / W) * 100 : 0;
  const first = pts[0], last = pts[pts.length - 1];

  return (
    <figure className="chart">
      <div className="chart-head">
        <figcaption>
          <strong>{name}: sluttkurs</strong>
          <span className="muted small"> {fmtDate(first.trade_date)} – {fmtDate(last.trade_date)} · siste {fmtNum(last.close)}</span>
        </figcaption>
        <div className="seg" role="group" aria-label="Tidsrom for kursgraf">
          {RANGES.map((r) => (
            <button key={r.id} aria-pressed={range === r.id} className={range === r.id ? "active" : ""} onClick={() => { setRange(r.id); setHover(null); }}>{r.label}</button>
          ))}
        </div>
      </div>
      <div className="chart-box" ref={boxRef}>
        <svg
          ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0}
          aria-label={`Kursgraf for ${name} fra ${fmtDate(first.trade_date)} til ${fmtDate(last.trade_date)} med markører for innsidekjøp og -salg. Bruk piltastene for å flytte markøren.`}
          onPointerMove={(e) => setHover(nearest(e.clientX))}
          onPointerLeave={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") { e.preventDefault(); setHover((h) => Math.max(0, (h ?? pts.length - 1) - 1)); }
            else if (e.key === "ArrowRight") { e.preventDefault(); setHover((h) => Math.min(pts.length - 1, (h ?? pts.length - 1) + 1)); }
            else if (e.key === "Escape") setHover(null);
          }}
          onBlur={() => setHover(null)}
        >
          {yTicks.map((v, i) => (
            <g key={i}>
              <line x1={ML} x2={W - MR} y1={sy(v)} y2={sy(v)} className="grid" />
              <text x={ML - 8} y={sy(v) + 4} textAnchor="end" className="axis">{fmtNum(Math.round(v * 100) / 100)}</text>
            </g>
          ))}
          {xTicks.map((t, i) => (
            <text key={i} x={sx(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === nx - 1 ? "end" : "middle"} className="axis">
              {range >= 365 ? fmtMonthYear(iso(t)) : fmtDateShort(iso(t))}
            </text>
          ))}
          <path d={line} className="price-line" />
          {markers.map((m, i) => {
            const open = m.t.is_open_market;
            const d = m.buy
              ? `M${m.x},${m.y + 3} l-6,10 h12 z`
              : `M${m.x},${m.y - 3} l-6,-10 h12 z`;
            return (
              <path key={i} d={d} className={`mk ${m.buy ? "buy" : "sell"}${open ? "" : " hollow"}`}>
                <title>{`${tradeTypeLabel[m.t.trade_type]}${open ? "" : " (ikke ordinær)"} ${fmtDate(m.t.trade_date)}: ${m.t.insider_name ?? "ukjent"}`}</title>
              </path>
            );
          })}
          {hp && (
            <g pointerEvents="none">
              <line x1={hx} x2={hx} y1={MT} y2={H - MB} className="crosshair" />
              <circle cx={hx} cy={hy} r={4} className="dot" />
            </g>
          )}
        </svg>
        {hp && (
          <div className="tip" style={{ left: `${Math.min(Math.max(tipLeft, 12), 88)}%` }} role="status">
            <strong>{fmtDate(hp.trade_date)}</strong>
            <div>Slutt: {fmtNum(hp.close)}{hp.open != null && <span className="muted"> · Åpning: {fmtNum(hp.open)}</span>}</div>
            {hTrades.map((m, i) => (
              <div key={i}>{m.buy ? "▲" : "▼"} {tradeTypeLabel[m.t.trade_type]}: {m.t.insider_name ?? "ukjent"}{m.t.is_open_market ? "" : " (ikke ordinær)"}</div>
            ))}
          </div>
        )}
      </div>
      <ul className="legend" aria-label="Tegnforklaring">
        <li><svg width="22" height="10" aria-hidden="true"><path d="M0,5 H22" className="price-line" /></svg> Sluttkurs</li>
        <li><svg width="14" height="14" aria-hidden="true"><path d="M7,2 l-6,10 h12 z" className="mk buy" /></svg> Innsidekjøp (fylt = ordinært)</li>
        <li><svg width="14" height="14" aria-hidden="true"><path d="M7,12 l-6,-10 h12 z" className="mk sell" /></svg> Innsidesalg</li>
        <li><svg width="14" height="14" aria-hidden="true"><path d="M7,2 l-6,10 h12 z" className="mk buy hollow" /></svg> Hul = ikke bekreftet ordinær</li>
      </ul>
      <details className="table-view">
        <summary>Vis kursdata som tabell</summary>
        <div className="table-wrap short">
          <table>
            <caption className="sr-only">Daglige kurser (nyeste først)</caption>
            <thead><tr><th scope="col">Dato</th><th scope="col" className="num">Åpning</th><th scope="col" className="num">Slutt</th></tr></thead>
            <tbody>
              {[...pts].reverse().slice(0, 250).map((p) => (
                <tr key={p.trade_date}><td>{fmtDate(p.trade_date)}</td><td className="num">{p.open != null ? fmtNum(p.open) : "–"}</td><td className="num">{fmtNum(p.close)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
