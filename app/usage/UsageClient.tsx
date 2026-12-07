"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { callApi } from "@/lib/browser-client";
import { formatCents, formatDuration } from "@/lib/hooper/cost";
import type { Balance, ListEnvelope, Pricing, UsageEvent } from "@/lib/hooper/types";
import { WirePanel, useExchangeLog } from "@/components/WirePanel";
import { Badge, Button, Card, Empty, KeyValue, type Tone } from "@/components/ui";

const STATUS_TONE: Record<UsageEvent["status"], Tone> = {
  held: "warn",
  settled: "ok",
  voided: "neutral",
};

const STATUS_MEANING: Record<UsageEvent["status"], string> = {
  held: "Reserved when you submitted: an estimate, never more than your available balance. Once the video is measured, before any processing, it becomes the real cost of that length. Nothing is charged yet.",
  settled: "The job finished. Credits were drawn at the video's measured length.",
  voided: "The job failed, never ran, or its measured length cost more than your credit. Nothing was charged and the reservation was released.",
};

export function UsageClient() {
  const { exchanges, push } = useExchangeLog();
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [balance, setBalance] = useState<Balance | null>(null);
  const [pricing, setPricing] = useState<Pricing | null>(null);
  const [status, setStatus] = useState<"" | UsageEvent["status"]>("");
  const [since, setSince] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const [usage, current] = await Promise.all([
      callApi<ListEnvelope<UsageEvent>>("GET", "/usage", {
        query: {
          limit: 25,
          status: status || undefined,
          // created[gte] / created[lte] take Unix seconds: a billing period is one call.
          "created[gte]": since ? Math.floor(new Date(`${since}T00:00:00`).getTime() / 1000) : undefined,
        },
      }),
      callApi<Balance>("GET", "/balance"),
    ]);
    push(usage.exchange);
    push(current.exchange);
    if (usage.ok && usage.data) setEvents(usage.data.data);
    if (current.ok && current.data) setBalance(current.data);
    setLoading(false);
  }, [push, status, since]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void (async () => {
      const result = await callApi<Pricing>("GET", "/pricing");
      push(result.exchange);
      if (result.ok) setPricing(result.data);
    })();
  }, [push]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-ink">Usage</h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-soft">
            <code className="font-mono text-xs">GET /v1/usage</code> — one row per job, in whole
            cents. This is what you reconcile against: each row carries the rate that applied when
            it was created, so a later price change never rewrites your history.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1 font-mono text-[11px] text-ink-faint">
            created[gte]
            <input
              type="date"
              value={since}
              onChange={(event) => setSince(event.target.value)}
              className="rounded border border-line-strong px-2 py-1 font-mono text-xs text-ink"
            />
          </label>
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as "" | UsageEvent["status"])}
            className="rounded border border-line-strong px-2 py-1 font-mono text-xs text-ink"
          >
            <option value="">all</option>
            <option value="held">held</option>
            <option value="settled">settled</option>
            <option value="voided">voided</option>
          </select>
          <Button variant="secondary" onClick={() => void load()}>
            Refresh
          </Button>
        </div>
      </div>

      {balance ? (
        <div className="grid gap-4 sm:grid-cols-4">
          {[
            ["Available", formatCents(balance.available_cents), "Credits minus open holds — what a submit is checked against"],
            ["On hold", formatCents(balance.held_cents), "Reserved for videos in progress; frees up as each is measured and settled"],
            [
              "Credits",
              formatCents(balance.credit_cents),
              `Live lots, oldest-expiring first.${pricing ? ` Every account starts with ${formatCents(pricing.trial_credit_cents)} free.` : ""}`,
            ],
            [
              "Rate",
              `${formatCents(balance.rate_cents_per_hour)}/h`,
              `Flash, 1080p at 30 fps; pro ${formatCents(balance.pro_rate_cents_per_hour)}/h. Locked onto every event at submit`,
            ],
          ].map(([label, value, hint]) => (
            <div key={label} className="rounded-lg border border-line bg-surface-raised p-3">
              <p className="text-xs text-ink-faint">{label}</p>
              <p className="mt-1 text-xl font-semibold text-ink">{value}</p>
              <p className="mt-1 text-[11px] text-ink-faint">{hint}</p>
            </div>
          ))}
        </div>
      ) : null}

      <Card
        title="Usage events"
        subtitle="held_seconds is the reservation, resized to the measured length before processing; measured is what was charged"
      >
        {loading ? (
          <Empty>Loading…</Empty>
        ) : events.length === 0 ? (
          <Empty>
            Nothing metered yet.{" "}
            <Link href="/submit" className="text-brand-ink underline">
              Submit a video
            </Link>
            .
          </Empty>
        ) : (
          <div className="scroll-x">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-[11px] uppercase tracking-wide text-ink-faint">
                  <th className="pb-2 font-medium">id</th>
                  <th className="pb-2 font-medium">session</th>
                  <th className="pb-2 font-medium">status</th>
                  <th className="pb-2 font-medium">held</th>
                  <th className="pb-2 font-medium">measured</th>
                  <th className="pb-2 font-medium">rate</th>
                  <th className="pb-2 font-medium">cost</th>
                  <th className="pb-2 font-medium">of which region</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id} className="border-b border-line last:border-0">
                    <td className="py-2 font-mono text-[11px] text-ink-faint">{event.id}</td>
                    <td className="py-2">
                      {event.session ? (
                        <Link
                          href={`/sessions/${event.session}`}
                          className="font-mono text-xs text-brand-ink underline"
                        >
                          {event.session}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2">
                      <Badge tone={STATUS_TONE[event.status]}>{event.status}</Badge>
                    </td>
                    <td className="py-2 font-mono text-xs text-ink-soft">
                      {formatDuration(event.held_seconds)}
                    </td>
                    <td className="py-2 font-mono text-xs text-ink-soft">
                      {/* Only a settled event was measured; a voided one keeps the held seconds. */}
                      {event.status === "settled" ? formatDuration(event.quantity_seconds) : "—"}
                    </td>
                    <td className="py-2 font-mono text-xs text-ink-faint">
                      {formatCents(event.rate_cents_per_hour)}/h
                    </td>
                    <td className="py-2 font-mono text-xs text-ink">{formatCents(event.cost_cents)}</td>
                    <td className="py-2 font-mono text-xs text-ink-faint">
                      {event.region_fee_cents_per_hour
                        ? `${formatCents(event.region_fee_cents)} (${formatCents(event.region_fee_cents_per_hour)}/h)`
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-4 border-t border-line pt-3">
          <KeyValue
            rows={(["held", "settled", "voided"] as const).map((value) => [
              value,
              STATUS_MEANING[value],
            ])}
          />
        </div>
      </Card>

      <WirePanel exchanges={exchanges} />
    </div>
  );
}
