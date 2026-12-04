import { useState } from "react";
import { supabase } from "./supabase";

export default function Login() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function sendLink(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim().toLowerCase(),
      options: { shouldCreateUser: false, emailRedirectTo: window.location.origin },
    });
    setBusy(false);
    if (error) setErr("Kunne ikke sende innloggingslenke. Sjekk at e-posten er godkjent, og vent litt hvis du nettopp har bedt om en.");
    else setSent(true);
  }

  // Brukes bare hvis e-postmalen inneholder en kode ({{ .Token }}).
  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    const { error } = await supabase.auth.verifyOtp({
      email: email.trim().toLowerCase(),
      token: code.trim(),
      type: "email",
    });
    setBusy(false);
    if (error) setErr("Ugyldig eller utløpt kode.");
  }

  return (
    <div className="wrap" style={{ maxWidth: 460 }}>
      <h1>InnsideRadar</h1>
      <p className="muted">Privat tilgang. Logg inn med godkjent e-post – du får en engangslenke.</p>
      {!sent ? (
        <form onSubmit={sendLink} className="row">
          <input type="email" required aria-label="E-post" placeholder="E-post" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          <button className="primary" disabled={busy}>Send innloggingslenke</button>
        </form>
      ) : (
        <>
          <p>Sjekk e-posten din og klikk lenken. Åpne den i <strong>denne nettleseren</strong>, så logges du inn automatisk.</p>
          <details>
            <summary className="muted">Fikk du en kode i stedet?</summary>
            <form onSubmit={verify} className="row" style={{ marginTop: 8 }}>
              <input inputMode="numeric" aria-label="Kode fra e-post" autoComplete="one-time-code" required placeholder="Kode fra e-post" value={code} onChange={(e) => setCode(e.target.value)} />
              <button disabled={busy}>Logg inn</button>
            </form>
          </details>
          <button type="button" className="link" onClick={() => { setSent(false); setCode(""); }}>Bytt e-post / send på nytt</button>
        </>
      )}
      {err && <p className="err">{err}</p>}
    </div>
  );
}
