import { ago, fmtDateTime, osloWeekday } from "./format";
import type { IngestRun } from "./types";

export interface IngestInfo { latest: IngestRun | null; ok: IngestRun | null }
export type Level = "ok" | "warn" | "error" | "none";
export interface IngestEval { level: Level; short: string; lines: { kind: "error" | "warn" | "ok" | "info"; text: string }[] }

export const STALE_HOURS = 2;

/** Vurderer innhentingsstatus. «Utdatert» gjelder kun hverdager (Europa/Oslo) når siste vellykkede innhenting er eldre enn 2 timer. */
export function evaluateIngest(info: IngestInfo | null, now = new Date()): IngestEval {
  if (!info || (!info.latest && !info.ok)) {
    return { level: "none", short: "Ingen innhentinger", lines: [{ kind: "info", text: "Ingen innhentinger er registrert ennå (ingest_runs er tom)." }] };
  }
  const lines: IngestEval["lines"] = [];
  let level: Level = "ok";
  let short = "Data oppdatert";
  const { latest, ok } = info;
  if (latest?.error) {
    level = "error";
    short = "Innhenting feilet";
    lines.push({ kind: "error", text: `Siste innhenting feilet (${fmtDateTime(latest.started_at)}): ${latest.error}` });
  }
  const okTime = ok?.finished_at ?? null;
  const ageMs = okTime ? now.getTime() - new Date(okTime).getTime() : null;
  const weekday = osloWeekday(now) <= 5;
  const stale = weekday && (ageMs == null || ageMs > STALE_HOURS * 3_600_000);
  if (stale) {
    if (level !== "error") { level = "warn"; short = "Data utdatert"; }
    lines.push({
      kind: "warn",
      text: okTime
        ? `Data kan være utdatert: siste vellykkede innhenting var ${fmtDateTime(okTime)} (${ago(okTime, now.getTime())}). Grensen på hverdager er ${STALE_HOURS} timer.`
        : "Data kan være utdatert: ingen vellykket innhenting er registrert.",
    });
  }
  if (okTime && level === "ok") {
    lines.push({ kind: "ok", text: `Siste vellykkede innhenting: ${fmtDateTime(okTime)} (${ago(okTime, now.getTime())}) · ${ok?.inserted ?? 0} nye av ${ok?.fetched ?? 0} hentet.` });
  } else if (okTime && !stale) {
    lines.push({ kind: "info", text: `Siste vellykkede innhenting: ${fmtDateTime(okTime)} (${ago(okTime, now.getTime())}).` });
  }
  return { level, short, lines };
}
