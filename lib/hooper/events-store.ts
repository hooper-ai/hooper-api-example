/**
 * The log of webhooks this app has RECEIVED, with the verification verdict
 * for each. In-memory by design: a demo should need no database.
 *
 * The caveat worth knowing: module scope lives as long as the process. That is
 * every request in `next dev`, but a serverless deployment may cold-start
 * between the delivery and your page load, so a deployed demo can show an
 * empty log. `/v1/events` is the durable record — that is the whole point of
 * Hooper having it.
 */
import type { VerifyResult } from "./verify";

export type ReceivedEvent = {
  /** Local row id, not Hooper's. */
  seq: number;
  receivedAt: number;
  /** `evt_…` when the payload parsed. */
  eventId: string | null;
  type: string | null;
  sessionId: string | null;
  signatureHeader: string | null;
  verdict: VerifyResult;
  /** Exactly the bytes received — what the signature was checked against. */
  rawBody: string;
  duplicate: boolean;
};

const MAX_EVENTS = 50;

const globalRef = globalThis as unknown as {
  __hooperReceived?: { seq: number; items: ReceivedEvent[]; seenEventIds: Set<string> };
};

function store() {
  if (!globalRef.__hooperReceived) {
    globalRef.__hooperReceived = { seq: 1, items: [], seenEventIds: new Set() };
  }
  return globalRef.__hooperReceived;
}

export function record(entry: Omit<ReceivedEvent, "seq" | "duplicate">): ReceivedEvent {
  const s = store();
  // At-least-once delivery: dedupe on the event id, exactly as the docs tell
  // customers to. Flagged rather than dropped so retries stay visible.
  const duplicate = Boolean(entry.eventId && s.seenEventIds.has(entry.eventId));
  if (entry.eventId) s.seenEventIds.add(entry.eventId);

  const row: ReceivedEvent = { ...entry, seq: s.seq++, duplicate };
  s.items.unshift(row);
  if (s.items.length > MAX_EVENTS) s.items.length = MAX_EVENTS;
  return row;
}

export function list(): ReceivedEvent[] {
  return store().items;
}

export function clear(): void {
  const s = store();
  s.items = [];
  s.seenEventIds.clear();
}
