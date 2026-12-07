/**
 * The receiver. THIS is the file to copy.
 *
 * Two rules, and the first one is where most integrations break:
 *
 *   1. Verify the RAW body. `await req.text()` — never `await req.json()`,
 *      which re-serializes and produces a different byte string, so the HMAC
 *      can never match. Parse only after the signature checks out.
 *   2. Answer fast with a 2xx. Any 2xx means delivered; anything else is
 *      retried on Hooper's backoff (1m, 5m, 30m, 2h, 6h, 12h, 24h). Do the
 *      real work asynchronously.
 *
 * Deliveries are at-least-once, so dedupe on the `evt_` id — see
 * `lib/hooper/events-store.ts`. Media URLs inside the event are signed and
 * expire (at least 7 days): store the session id, not the URLs.
 *
 * https://developer.hooper.gg/webhooks
 */
import { NextRequest, NextResponse } from "next/server";
import { serverConfig } from "@/lib/env";
import { SIGNATURE_HEADER, verify, type VerifyResult } from "@/lib/hooper/verify";
import { record } from "@/lib/hooper/events-store";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const header = req.headers.get(SIGNATURE_HEADER);
  const secret = serverConfig().HOOPER_WEBHOOK_SECRET;

  let verdict: VerifyResult;
  if (!secret) {
    // Without the secret nothing can be verified. Never accept unverified —
    // a silent accept is how a forged event gets in.
    verdict = { ok: false, reason: "no_secret" };
  } else {
    verdict = await verify(secret, raw, header);
  }

  let eventId: string | null = null;
  let type: string | null = null;
  let sessionId: string | null = null;
  try {
    const parsed = JSON.parse(raw) as {
      id?: string;
      type?: string;
      data?: { object?: { id?: string } };
    };
    eventId = parsed.id ?? null;
    type = parsed.type ?? null;
    sessionId = parsed.data?.object?.id ?? null;
  } catch {
    /* an unparseable body is still worth logging, with its verdict */
  }

  record({
    receivedAt: Math.floor(Date.now() / 1000),
    eventId,
    type,
    sessionId,
    signatureHeader: header,
    verdict,
    rawBody: raw,
  });

  if (!verdict.ok && verdict.reason === "no_secret") {
    // Our misconfiguration, not a bad event: a 5xx makes Hooper retry for
    // about two days, so nothing is lost once the secret is set.
    return NextResponse.json({ received: false, reason: verdict.reason }, { status: 500 });
  }
  if (!verdict.ok) {
    return NextResponse.json({ received: false, reason: verdict.reason }, { status: 400 });
  }
  // Hand the event to your own queue here, then answer. This app only logs it.
  return NextResponse.json({ received: true });
}
