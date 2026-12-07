"use client";

import { useCallback, useEffect, useState } from "react";
import type { PublicConfig } from "@/lib/env";
import { callApi } from "@/lib/browser-client";
import type { ApiEvent, ListEnvelope, WebhookEndpoint } from "@/lib/hooper/types";
import type { ReceivedEvent } from "@/lib/hooper/events-store";
import { WirePanel, useExchangeLog } from "@/components/WirePanel";
import { Badge, Button, Card, Empty, Field, inputClass, type Tone } from "@/components/ui";
import { CodeBlock, JsonBlock } from "@/components/CodeBlock";

const VERDICT: Record<string, { tone: Tone; label: string; explain: string }> = {
  ok: { tone: "ok", label: "valid", explain: "HMAC matched and the timestamp is inside 300s." },
  missing: {
    tone: "bad",
    label: "no signature",
    explain: "No Hooper-Signature header: not from Hooper. Answered 400.",
  },
  no_secret: {
    tone: "warn",
    label: "not verified",
    explain:
      "HOOPER_WEBHOOK_SECRET is not set, so nothing can be verified. Answered 500, so Hooper retries for about two days while you fix it.",
  },
  malformed: { tone: "bad", label: "malformed", explain: "Header did not parse as t=…,v1=…" },
  mismatch: {
    tone: "bad",
    label: "bad signature",
    explain: "HMAC did not match — a forged body, the wrong secret, or JSON re-serialized before verifying.",
  },
  stale: {
    tone: "warn",
    label: "stale",
    explain: "Signature is genuine but older than 300s — a replay.",
  },
};

export function WebhooksClient({ config }: { config: PublicConfig }) {
  const { exchanges, push } = useExchangeLog();
  const [endpoints, setEndpoints] = useState<WebhookEndpoint[]>([]);
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null);
  const [url, setUrl] = useState(config.webhookUrl ?? "");
  const [description, setDescription] = useState("demo receiver");
  const [received, setReceived] = useState<ReceivedEvent[]>([]);
  const [events, setEvents] = useState<ApiEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replayResult, setReplayResult] = useState<string | null>(null);

  const loadEndpoints = useCallback(async () => {
    const result = await callApi<ListEnvelope<WebhookEndpoint>>("GET", "/webhook_endpoints");
    push(result.exchange);
    if (result.ok && result.data) setEndpoints(result.data.data);
  }, [push]);

  const loadReceived = useCallback(async () => {
    const response = await fetch("/api/received-events", { cache: "no-store" });
    const body = (await response.json()) as { data: ReceivedEvent[] };
    setReceived(body.data);
  }, []);

  const loadEvents = useCallback(async () => {
    const result = await callApi<ListEnvelope<ApiEvent>>("GET", "/events", { query: { limit: 10 } });
    push(result.exchange);
    if (result.ok && result.data) setEvents(result.data.data);
  }, [push]);

  useEffect(() => {
    void loadEndpoints();
    void loadReceived();
    // The local log only changes when Hooper POSTs us, so a slow poll is plenty.
    const timer = setInterval(() => void loadReceived(), 4000);
    return () => clearInterval(timer);
  }, [loadEndpoints, loadReceived]);

  async function register() {
    setBusy(true);
    setError(null);
    const result = await callApi<WebhookEndpoint>("POST", "/webhook_endpoints", {
      body: { url, description },
    });
    push(result.exchange);
    if (result.ok && result.data) {
      if (result.data.secret) setSecret({ id: result.data.id, value: result.data.secret });
      await loadEndpoints();
    } else if (result.error) {
      setError(`${result.status} ${result.error.code}: ${result.error.message}`);
    }
    setBusy(false);
  }

  async function sendTest(id: string) {
    setBusy(true);
    const result = await callApi("POST", `/webhook_endpoints/${id}/test`);
    push(result.exchange);
    setTimeout(() => void loadReceived(), 400);
    setBusy(false);
  }

  async function remove(id: string) {
    setBusy(true);
    const result = await callApi("DELETE", `/webhook_endpoints/${id}`);
    push(result.exchange);
    await loadEndpoints();
    setBusy(false);
  }

  /** Signs a real event with your secret and posts it to this app's receiver. */
  async function replay(eventId: string) {
    setBusy(true);
    setReplayResult(null);
    const response = await fetch("/api/replay-event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_id: eventId }),
    });
    const body = await response.json();
    setReplayResult(JSON.stringify(body, null, 2));
    setTimeout(() => void loadReceived(), 300);
    setBusy(false);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-ink">Webhooks</h1>
        <p className="mt-1 max-w-2xl text-sm text-ink-soft">
          How you find out a job finished without polling. Every event is signed with HMAC-SHA256
          over the exact bytes sent, so you can prove a delivery came from Hooper and was not
          altered. Register an endpoint below and watch deliveries arrive and get verified live.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Register an endpoint"
          subtitle="POST /v1/webhook_endpoints — the signing secret comes back once and is never shown again"
        >
          <div className="space-y-3">
            <Field
              label="url"
              hint="A public https URL that reaches this app's /api/webhooks/hooper: a tunnel to localhost:3001, or your deployment. Localhost and private addresses are refused."
            >
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://your-tunnel.example.com/api/webhooks/hooper"
                className={inputClass}
              />
            </Field>
            <Field label="description">
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Button onClick={() => void register()} disabled={busy || !url.trim()}>
              Register
            </Button>
            {error ? (
              <p className="rounded bg-bad-soft p-2 font-mono text-[11px] text-bad">{error}</p>
            ) : null}
          </div>

          {secret ? (
            <div className="mt-4 rounded border border-warn bg-warn-soft p-3">
              <p className="text-xs font-semibold text-warn">
                Secret for {secret.id} — shown once, never again
              </p>
              <div className="mt-1.5">
                <CodeBlock text={secret.value} maxHeightClass="max-h-20" />
              </div>
              <p className="mt-2 text-[11px] text-warn">
                Store it now — you cannot retrieve it later, and rotating means creating a new
                endpoint. In this demo it goes in <code className="font-mono">.env.local</code> as{" "}
                <code className="font-mono">HOOPER_WEBHOOK_SECRET</code>; without it, deliveries
                below read <em>no signature</em> because nothing can be verified.
              </p>
            </div>
          ) : null}
        </Card>

        <Card
          title="Endpoints"
          actions={
            <Button variant="secondary" onClick={() => void loadEndpoints()}>
              Refresh
            </Button>
          }
        >
          {endpoints.length === 0 ? (
            <Empty>No endpoints registered.</Empty>
          ) : (
            <ul className="space-y-2">
              {endpoints.map((endpoint) => (
                <li key={endpoint.id} className="rounded border border-line p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={endpoint.status === "enabled" ? "ok" : "warn"}>
                      {endpoint.status}
                    </Badge>
                    <span className="font-mono text-[11px] text-ink-faint">{endpoint.id}</span>
                  </div>
                  <p className="mt-1 break-all font-mono text-[11px] text-ink-soft">{endpoint.url}</p>
                  <p className="mt-0.5 text-[11px] text-ink-faint">
                    events: {endpoint.enabled_events.join(", ")}
                  </p>
                  <div className="mt-2 flex gap-2">
                    <Button variant="secondary" onClick={() => void sendTest(endpoint.id)} disabled={busy}>
                      Send test event
                    </Button>
                    <Button variant="danger" onClick={() => void remove(endpoint.id)} disabled={busy}>
                      Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card
        title="Receiving webhooks on your machine"
        subtitle="Hooper delivers only to public https, so localhost needs one of these"
      >
        <ol className="space-y-2 text-sm text-ink-soft">
          <li>
            <strong className="text-ink">Expose this app.</strong> Run a tunnel to port 3001, for
            example <code className="font-mono text-xs">ngrok http 3001</code> or{" "}
            <code className="font-mono text-xs">cloudflared tunnel --url http://localhost:3001</code>
            , and register <code className="font-mono text-xs">&lt;tunnel url&gt;/api/webhooks/hooper</code>{" "}
            above. Then <em>Send test event</em> reaches you, and so does every real session.
          </li>
          <li>
            <strong className="text-ink">Or replay an event here.</strong> Load events below and
            press <em>Replay here</em>: this app fetches the real event, signs it with your{" "}
            <code className="font-mono text-xs">HOOPER_WEBHOOK_SECRET</code> exactly as Hooper
            does, and posts it to its own receiver. Your handler runs end to end, with no tunnel.
          </li>
        </ol>
        {!config.hasWebhookSecret ? (
          <p className="mt-3 rounded bg-warn-soft p-2 text-[11px] text-warn">
            Set <code className="font-mono">HOOPER_WEBHOOK_SECRET</code> in{" "}
            <code className="font-mono">.env.local</code> (the secret your endpoint was created
            with) to verify deliveries and to replay events.
          </p>
        ) : null}
        {replayResult ? (
          <div className="mt-3">
            <JsonBlock raw={replayResult} maxHeightClass="max-h-40" allowRaw={false} />
          </div>
        ) : null}
      </Card>

      <Card
        title="Deliveries received here"
        subtitle="What this app received, and whether each signature checked out"
        actions={
          <Button
            variant="secondary"
            onClick={async () => {
              await fetch("/api/received-events", { method: "DELETE" });
              void loadReceived();
            }}
          >
            Clear
          </Button>
        }
      >
        {received.length === 0 ? (
          <Empty>
            Nothing delivered yet. Register an endpoint above and send a test event, or replay an
            event from the list below — either proves your receiver works before a real job ends.
          </Empty>
        ) : (
          <ul className="space-y-2">
            {received.map((item) => {
              const verdict = VERDICT[item.verdict.ok ? "ok" : item.verdict.reason];
              return (
                <li key={item.seq} className="rounded border border-line p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={verdict.tone}>{verdict.label}</Badge>
                    <span className="font-mono text-[11px] text-ink">{item.type ?? "unparsed"}</span>
                    <span className="font-mono text-[11px] text-ink-faint">
                      {item.eventId ?? "—"}
                    </span>
                    {item.sessionId ? (
                      <span className="font-mono text-[11px] text-ink-faint">{item.sessionId}</span>
                    ) : null}
                    {item.duplicate ? <Badge tone="info">duplicate — deduped</Badge> : null}
                    <span className="ml-auto font-mono text-[11px] text-ink-faint">
                      {new Date(item.receivedAt * 1000).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-ink-soft">{verdict.explain}</p>
                  <details className="mt-2">
                    <summary className="text-[11px] text-ink-faint">
                      signature and payload
                    </summary>
                    <div className="mt-2 space-y-2">
                      <div>
                        <p className="mb-1 text-[11px] text-ink-faint">Hooper-Signature</p>
                        <CodeBlock
                          text={item.signatureHeader ?? "(no Hooper-Signature header)"}
                          maxHeightClass="max-h-24"
                          tone="soft"
                        />
                      </div>
                      <div>
                        <p className="mb-1 text-[11px] text-ink-faint">
                          Event payload — switch to <span className="font-mono">raw</span> to see the
                          exact bytes the signature covers
                        </p>
                        <JsonBlock raw={item.rawBody} maxHeightClass="max-h-72" />
                      </div>
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card
        title="If you miss a delivery"
        subtitle="GET /v1/events — Hooper's own record, so a receiver outage is never data loss"
        actions={
          <Button variant="secondary" onClick={() => void loadEvents()}>
            Load events
          </Button>
        }
      >
        {events.length === 0 ? (
          <Empty>
            Load Hooper&apos;s event log. Deliveries are at-least-once and can fail; this endpoint
            lets you backfill anything your receiver missed, and dedupe on the evt_ id.
          </Empty>
        ) : (
          <ul className="space-y-1.5">
            {events.map((event) => (
              <li key={event.id} className="flex flex-wrap items-center gap-2 text-xs">
                <Badge tone={event.type === "session.failed" ? "bad" : "ok"}>{event.type}</Badge>
                <span className="font-mono text-[11px] text-ink-faint">{event.id}</span>
                <span className="font-mono text-[11px] text-ink-soft">{event.data.object.id}</span>
                <span className="ml-auto font-mono text-[11px] text-ink-faint">
                  {new Date(event.created * 1000).toLocaleString()}
                </span>
                <Button
                  variant="secondary"
                  onClick={() => void replay(event.id)}
                  disabled={busy || !config.hasWebhookSecret}
                  title="Sign this event with your secret and post it to this app's receiver"
                >
                  Replay here
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <WirePanel exchanges={exchanges} />
    </div>
  );
}
