import type { Direction } from "./types";

const dt = new Intl.DateTimeFormat("nb-NO", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Oslo" });
export const fmtDateTime = (iso: string | null) => (iso ? dt.format(new Date(iso)) : "–");

export const dirLabel: Record<Direction, string> = {
  buy: "antatt kjøp",
  sell: "antatt salg",
  unclear: "uklart",
};
