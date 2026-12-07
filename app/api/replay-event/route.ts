/**
 * Test your receiver without a tunnel.
 *
 * Hooper only delivers to a public https URL, so a receiver on localhost
 * never hears from it. This route fetches a real event from `GET /v1/events`,
 * signs it with YOUR webhook secret exactly as Hooper signs deliveries, and
 * POSTs it to this app's own receiver. Your handler code runs end to end:
 * raw body, signature, dedupe.
 *
 * It is a development aid, not part of an integration. To see Hooper's own
 * deliveries, expose the receiver (a tunnel, or a deployment) and register
 * that URL.
 */
import { NextRequest, NextResponse } from "next/server";
import { serverConfig } from "@/lib/env";
import { exchange } from "@/lib/hooper/client";
import { handleMock } from "@/lib/hooper/mock";
import { SIGNATURE_HEADER, sign } from "@/lib/hooper/verify";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const config = serverConfig();
  if (!config.HOOPER_WEBHOOK_SECRET) {
    return NextResponse.json(
      { error: { code: "no_secret", message: "Set HOOPER_WEBHOOK_SECRET in .env.local first: it signs the replay." } },
      { status: 400 },
    );
  }
  const { event_id: eventId } = ((await req.json().catch(() => ({}))) ?? {}) as { event_id?: string };
  if (!eventId || !/^evt_[A-Za-z0-9_]+$/.test(eventId)) {
    return NextResponse.json({ error: { code: "invalid_request", message: "event_id must be an evt_ id" } }, { status: 400 });
  }

  const fetched = config.HOOPER_MOCK
    ? handleMock("GET", `/events/${eventId}`, new URLSearchParams(), undefined)
    : await exchange({ path: `/events/${eventId}` }).then((ex) => ({ status: ex.status, body: ex.responseBody }));
  if (fetched.status !== 200) {
    return NextResponse.json(fetched.body, { status: fetched.status });
  }

  const raw = JSON.stringify(fetched.body);
  const delivery = await fetch(new URL("/api/webhooks/hooper", req.nextUrl.origin), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [SIGNATURE_HEADER]: await sign(config.HOOPER_WEBHOOK_SECRET, raw),
      "Hooper-Event-Id": eventId,
    },
    body: raw,
    cache: "no-store",
  });
  return NextResponse.json({
    object: "webhook_replay",
    event: eventId,
    delivered: delivery.ok,
    response_status: delivery.status,
  });
}
