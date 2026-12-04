import { api } from "./api";
import { fmtDate, fmtDateTime, fmtInt, parseStatusLabel } from "./format";
import { href, useAsync } from "./hooks";
import type { IngestRun, ParseStatus } from "./types";
import { Disclaimer, ErrorBox, Loading, Stat } from "./ui";

const dur = (r: IngestRun) =>
  r.finished_at ? `${Math.max(0, Math.round((Date.parse(r.finished_at) - Date.parse(r.started_at)) / 1000))} s` : "–";

export default function Status() {
  const { data, error, loading, reload } = useAsync(() => api.drift(), []);
  const order: ParseStatus[] = ["parsed", "no_trades", "pending", "failed"];
  return (
    <>
      <h1 tabIndex={-1}>Drift og status</h1>
      <p className="muted small">Teknisk oversikt over innhenting, parsing og kursdata. <button className="link" onClick={reload}>Oppdater</button></p>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data && <Loading what="status" />}
      {data && (
        <>
          <section aria-labelledby="h-parse">
            <h2 id="h-parse">Parse-status for meldinger</h2>
            <div className="stats">
              {order.map((s) => (
                <Stat key={s} label={parseStatusLabel[s]} value={fmtInt(data.parse[s])}
                  sub={s === "no_trades" || s === "failed" ? <a href={href("handler", "uparsede")}>Se meldingene</a> : undefined} />
              ))}
              <Stat label="Meldinger totalt" value={fmtInt(data.messagesTotal)} />
              <Stat label="Handler totalt" value={fmtInt(data.tradesTotal)} sub={data.parserVersion ? `parser ${data.parserVersion}` : undefined} />
            </div>
          </section>

          <section aria-labelledby="h-prices">
            <h2 id="h-prices">Kursdata</h2>
            <div className="stats">
              <Stat label="Kursdager lagret" value={fmtInt(data.priceDays)} sub={data.latestPriceDate ? `siste dag ${fmtDate(data.latestPriceDate)}` : "ingen kurser lagret"} />
              <Stat label="Aktive kurssymboler" value={fmtInt(data.symbolsActive)} />
              <Stat label="Symboler med vellykket henting" value={fmtInt(data.symbolsWithPrices)} sub="har last_ok_at satt" />
              <Stat label="Symboler med feil" value={fmtInt(data.symbolsWithError)} sub="har last_error satt" />
            </div>
          </section>

          <section aria-labelledby="h-runs">
            <h2 id="h-runs">Siste 20 innhentinger</h2>
            {data.runs.length === 0 ? <p className="muted">Ingen innhentinger registrert ennå.</p> : (
              <div className="table-wrap">
                <table className="resp">
                  <caption className="sr-only">Siste 20 kjøringer av innhenting fra NewsWeb</caption>
                  <thead>
                    <tr>
                      <th scope="col">Startet</th><th scope="col">Varighet</th><th scope="col" className="num">Hentet</th>
                      <th scope="col" className="num">Nye</th><th scope="col">Resultat</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.runs.map((r) => (
                      <tr key={r.id}>
                        <td data-label="Startet">{fmtDateTime(r.started_at)}</td>
                        <td data-label="Varighet">{dur(r)}</td>
                        <td data-label="Hentet" className="num">{fmtInt(r.fetched)}</td>
                        <td data-label="Nye" className="num">{fmtInt(r.inserted)}</td>
                        <td data-label="Resultat">
                          {r.error
                            ? <span className="err-t"><span aria-hidden="true">✕</span> Feil: {r.error}</span>
                            : r.finished_at ? <span className="ok-t"><span aria-hidden="true">✓</span> OK</span>
                            : <span className="warn-t"><span aria-hidden="true">…</span> Ikke avsluttet</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <section aria-labelledby="h-ver">
        <h2 id="h-ver">Versjon og kilder</h2>
        <ul className="plain">
          <li>Frontend: InnsideRadar {__APP_VERSION__} (bygget {__BUILD_DATE__}).</li>
          <li>Meldinger: Oslo Børs NewsWeb, åpent men udokumentert JSON-API som kan endre seg uten varsel. Innhenting hvert 10. minutt.</li>
          <li>Handler: maskinelt parset fra KRT-1500-skjema eller meldingstekst, med oppgitt sikkerhet. Score er heuristikk (signalmodell v1).</li>
          <li>Kurser: gratis, uoffisiell kilde (standard Yahoo-symboler, f.eks. AKER.OL), hentet på hverdager etter børsslutt. Ikke justert for utbytte/splitt.</li>
        </ul>
      </section>
      <Disclaimer />
    </>
  );
}
