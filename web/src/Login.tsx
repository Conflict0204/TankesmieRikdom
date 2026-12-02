import { useState } from "react";
import { supabase } from "./supabase";

export default function Login() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim().toLowerCase(),
      options: { shouldCreateUser: false },
    });
    setBusy(false);
    if (error) setErr("Kunne ikke sende kode. Sjekk at e-posten er godkjent.");
    else setSent(true);
  }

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
    <div className="wrap" style={{ maxWidth: 420 }}>
      <h1>InnsideRadar</h1>
      <p className="muted">Privat tilgang. Logg inn med godkjent e-post – du får en engangskode.</p>
      {!sent ? (
        <form onSubmit={sendCode} className="row">
          <input type="email" required placeholder="E-post" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          <button className="primary" disabled={busy}>Send kode</button>
        </form>
      ) : (
        <form onSubmit={verify} className="row">
          <input inputMode="numeric" autoComplete="one-time-code" required placeholder="Kode fra e-post" value={code} onChange={(e) => setCode(e.target.value)} />
          <button className="primary" disabled={busy}>Logg inn</button>
          <button type="button" className="link" onClick={() => { setSent(false); setCode(""); }}>Bytt e-post</button>
        </form>
      )}
      {err && <p className="err">{err}</p>}
    </div>
  );
}
