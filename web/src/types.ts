export type Direction = "buy" | "sell" | "unclear";

export interface Message {
  message_id: number;
  issuer_id: number | null;
  issuer_sign: string | null;
  issuer_name: string | null;
  title: string;
  published_at: string;
  num_attachments: number;
  is_correction: boolean;
  body: string | null;
  direction_guess: Direction | null;
  url: string;
}

export interface Issuer {
  issuer_id: number;
  sign: string | null;
  name: string;
}

export interface Activity extends Issuer {
  msgs_30d: number;
  msgs_90d: number;
  msgs_365d: number;
  buy_guess_90d: number;
  sell_guess_90d: number;
  last_message_at: string | null;
}

export interface IngestRun {
  started_at: string;
  finished_at: string | null;
  fetched: number | null;
  inserted: number | null;
  error: string | null;
}
