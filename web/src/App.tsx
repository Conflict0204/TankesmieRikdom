import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { configured, supabase } from "./supabase";
import Login from "./Login";
import Feed from "./Feed";
import Watchlist from "./Watchlist";
import { fmtDateTime } from "./format";
import type { IngestRun } from "./types";

type Tab = "feed" | "watch";

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>("feed");
  const [watch, setWatch] = useState<Set<number>>(new Set());
  const [run, setRun] = useState<IngestRun | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true); });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) return;
    supabase.from("watchlist").select("issuer_id").then(({ data, error }) => {
      if (error) setErr("Ingen tilgang eller feil ved henting. Er e-posten godkjent?");
      else setWatch(new Set((data ?? []).map((r) => r.issuer_id as number)));
    });
    supabase.from("ingest_runs").select("started_at,finished_at,fetched,inserted,error")
      .order("started_at", { ascending: false }).limit(1)
      .then(({ data }) => setRun((data?.[0] as IngestRun | undefined) ?? null));
  }, [session]);

  const toggleWatch = useCallback(async (issuerId: number, _name: string) => {
    const has = watch.has(issuerId);
    const next = new Set(watch);
    if (has) next.delete(issuerId); else next.add(issuerId);
    setWatch(next);
    const { error } = has
      ? await supabase.from("watchlist").delete().eq("issuer_id", issuerId)
      : await supabase.from("watchlist").insert({ issuer_id: issuerId, added_by: session?.user.email ?? null });
    if (error) { setWatch(watch); setErr("Kunne ikke oppdatere mine aksjer."); }
  }, [watch, session]);

  if (!configured) {
    return <div className="wrap"><h1>InnsideRadar</h1><p className="err">Mangler VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Se README.</p></div>;
  }
  if (!ready) return <div className="wrap muted">Laster…</div>;
  if (!session) return <Login />;

  return (
    <div className="wrap">
      <header className="top">
        <h1>InnsideRadar</h1>
        <nav>
          <button className={tab === "feed" ? "active" : ""} onClick={() => setTab("feed")}>Meldinger</button>
          <button className={tab === "watch" ? "active" : ""} onClick={() => setTab("watch")}>Mine aksjer ({watch.size})</button>
        </nav>
        <button onClick={() => supabase.auth.signOut()}>Logg ut</button>
      </header>
      {err && <p className="err">{err}</p>}
      {tab === "feed" ? <Feed watch={watch} toggleWatch={toggleWatch} /> : <Watchlist watch={watch} toggleWatch={toggleWatch} />}
      <footer className="muted">
        {run
          ? run.error
            ? <span className="err">Siste innhenting feilet ({fmtDateTime(run.started_at)}): {run.error}</span>
            : <>Siste innhenting: {fmtDateTime(run.finished_at ?? run.started_at)} · {run.inserted ?? 0} nye av {run.fetched ?? 0}</>
          : "Ingen innhentinger registrert ennå."}
        {" · "}Kilde: Oslo Børs NewsWeb. Ikke finansiell rådgivning.
      </footer>
    </div>
  );
}
