import { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabase";
import { dirLabel, fmtDateTime } from "./format";
import type { Message } from "./types";

interface Props {
  watch: Set<number>;
  toggleWatch: (issuerId: number, name: string) => void;
}

export default function Feed({ watch, toggleWatch }: Props) {
  const [rows, setRows] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [days, setDays] = useState(14);
  const [onlyWatch, setOnlyWatch] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    let cancel = false;
    setLoading(true); setErr(null);
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    supabase
      .from("insider_messages")
      .select("message_id,issuer_id,issuer_sign,issuer_name,title,published_at,num_attachments,is_correction,body,direction_guess,url")
      .gte("published_at", since)
      .order("published_at", { ascending: false })
      .limit(500)
      .then(({ data, error }) => {
        if (cancel) return;
        if (error) setErr("Kunne ikke hente meldinger.");
        else setRows((data ?? []) as Message[]);
        setLoading(false);
      });
    return () => { cancel = true; };
  }, [days]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return rows.filter((m) => {
      if (onlyWatch && !(m.issuer_id && watch.has(m.issuer_id))) return false;
      if (!s) return true;
      return `${m.issuer_sign ?? ""} ${m.issuer_name ?? ""} ${m.title}`.toLowerCase().includes(s);
    });
  }, [rows, q, onlyWatch, watch]);

  return (
    <section>
      <div className="row">
        <input placeholder="Søk selskap/ticker/tittel" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Periode">
          {[3, 7, 14, 30, 90, 365].map((d) => <option key={d} value={d}>Siste {d} dager</option>)}
        </select>
        <label><input type="checkbox" checked={onlyWatch} onChange={(e) => setOnlyWatch(e.target.checked)} /> Kun mine aksjer</label>
        <span className="muted">{shown.length} meldinger</span>
      </div>
      {err && <p className="err">{err}</p>}
      {loading && <p className="muted">Laster…</p>}
      {!loading && !err && shown.length === 0 && <p className="muted">Ingen meldinger funnet.</p>}
      {shown.map((m) => (
        <div className="card" key={m.message_id}>
          <div className="meta">
            {m.issuer_id && (
              <button
                className={"star" + (watch.has(m.issuer_id) ? " on" : "")}
                title={watch.has(m.issuer_id) ? "Fjern fra mine aksjer" : "Legg til i mine aksjer"}
                onClick={() => toggleWatch(m.issuer_id!, m.issuer_name ?? "")}
              >{watch.has(m.issuer_id) ? "★" : "☆"}</button>
            )}
            <strong>{m.issuer_sign ?? "?"}</strong>
            <span>{m.issuer_name}</span>
            <span className="muted">{fmtDateTime(m.published_at)}</span>
            {m.direction_guess && m.direction_guess !== "unclear" && (
              <span className={"tag " + m.direction_guess} title="Automatisk gjetning fra meldingsteksten – verifiser i meldingen">{dirLabel[m.direction_guess]}</span>
            )}
            {m.is_correction && <span className="tag corr">korrigering</span>}
            {m.num_attachments > 0 && <span className="tag">{m.num_attachments} vedlegg</span>}
          </div>
          <div style={{ margin: "6px 0" }}>{m.title}</div>
          <div className="meta">
            <a href={m.url} target="_blank" rel="noopener noreferrer">Åpne i NewsWeb ↗</a>
            {m.body && (
              <button className="link" onClick={() => setOpen(open === m.message_id ? null : m.message_id)}>
                {open === m.message_id ? "Skjul tekst" : "Vis tekst"}
              </button>
            )}
          </div>
          {open === m.message_id && m.body && <pre className="body">{m.body}</pre>}
        </div>
      ))}
    </section>
  );
}
