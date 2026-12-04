// Ren logikk (ingen I/O) for å hindre dobbelttelling av samme transaksjon:
//  1. Korrigeringsmelding C (corrects_message = X) med handler erstatter X: Xs handler fjernes og X settes til 'no_trades'.
//  2. Samme transaksjon i flere meldinger (norsk/engelsk versjon, gjentatt melding): den senest publiserte slettes.
import { sameTransaction } from "./parse.ts";
import type { ParsedTrade } from "./parse.ts";

export interface ReconMessage {
  message_id: number;
  issuer_id: number | null;
  published_at: string;
  corrects_message: number | null;
}
export interface ReconTrade extends Pick<ParsedTrade, "trade_type" | "quantity" | "trade_date" | "price" | "isin" | "insider_name" | "related_entity"> {
  message_id: number;
  seq: number;
}
export interface ReconPlan {
  deleteTrades: { message_id: number; seq: number }[];
  /** Meldinger som står igjen uten handler etter sletting. */
  noTrades: { message_id: number; reason: string }[];
}

export function planReconciliation(messages: ReconMessage[], trades: ReconTrade[]): ReconPlan {
  const byMsg = new Map<number, ReconTrade[]>();
  for (const t of trades) { const a = byMsg.get(t.message_id) ?? []; a.push(t); byMsg.set(t.message_id, a); }
  const msgById = new Map(messages.map((m) => [m.message_id, m]));
  const deleted = new Set<string>();
  const reasons = new Map<number, string>();
  const key = (t: { message_id: number; seq: number }) => `${t.message_id}:${t.seq}`;

  // 1) korrigeringer
  for (const c of messages) {
    if (!c.corrects_message || !(byMsg.get(c.message_id)?.length)) continue;
    const x = c.corrects_message;
    if (!msgById.has(x) || x === c.message_id) continue;
    for (const t of byMsg.get(x) ?? []) deleted.add(key(t));
    if (byMsg.get(x)?.length) reasons.set(x, `Erstattet av korrigering ${c.message_id}`);
  }

  // 2) dubletter på tvers av meldinger, per utsteder, eldste melding vinner
  const order = [...messages].sort((a, b) => a.published_at.localeCompare(b.published_at) || a.message_id - b.message_id);
  const kept: { t: ReconTrade; issuer: number | null }[] = [];
  for (const m of order) {
    for (const t of byMsg.get(m.message_id) ?? []) {
      if (deleted.has(key(t))) continue;
      const dup = kept.find((k) => k.issuer === m.issuer_id && k.t.message_id !== m.message_id && sameTransaction(k.t, t));
      if (dup) { deleted.add(key(t)); if (!reasons.has(m.message_id)) reasons.set(m.message_id, `Duplikat av melding ${dup.t.message_id}`); }
      else kept.push({ t, issuer: m.issuer_id });
    }
  }

  const deleteTrades = [...deleted].map((k) => { const [m, s] = k.split(":").map(Number); return { message_id: m, seq: s }; });
  const noTrades: ReconPlan["noTrades"] = [];
  for (const [mid, list] of byMsg) {
    if (list.length && list.every((t) => deleted.has(key(t)))) noTrades.push({ message_id: mid, reason: reasons.get(mid) ?? "Erstattet" });
  }
  return { deleteTrades, noTrades };
}
