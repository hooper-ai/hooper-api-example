"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { callApi } from "@/lib/browser-client";
import { formatCents, formatDuration } from "@/lib/hooper/cost";
import type { ListEnvelope, Session, SessionStatus } from "@/lib/hooper/types";
import { WirePanel, useExchangeLog } from "@/components/WirePanel";
import { Badge, Button, Card, Empty, type Tone } from "@/components/ui";

export const STATUS_TONE: Record<SessionStatus, Tone> = {
  queued: "neutral",
  processing: "info",
  processed: "ok",
  failed: "bad",
};

const PAGE_SIZE = 10;

/**
 * Cursor pagination, done the way the envelope intends: ask for `limit`, use
 * `has_more` to decide whether a next page exists, and pass the last id as
 * `starting_after`. No offsets, no total count.
 */
export function SessionsClient() {
  const { exchanges, push } = useExchangeLog();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [cursors, setCursors] = useState<string[]>([]);
  const [status, setStatus] = useState<"" | SessionStatus>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (startingAfter?: string) => {
      setLoading(true);
      const result = await callApi<ListEnvelope<Session>>("GET", "/sessions", {
        query: { limit: PAGE_SIZE, starting_after: startingAfter, status: status || undefined },
      });
      push(result.exchange);
      if (result.ok && result.data) {
        setSessions(result.data.data);
        setHasMore(result.data.has_more);
        setError(null);
      } else if (result.error) {
        setError(`${result.error.code}: ${result.error.message}`);
      }
      setLoading(false);
    },
    [push, status],
  );

  useEffect(() => {
    setCursors([]);
    void load();
  }, [load]);

  function next() {
    const last = sessions[sessions.length - 1];
    if (!last) return;
    setCursors((current) => [...current, last.id]);
    void load(last.id);
  }

  function previous() {
    const remaining = cursors.slice(0, -1);
    setCursors(remaining);
    void load(remaining[remaining.length - 1]);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-ink">Sessions</h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-soft">
            <code className="font-mono text-xs">GET /v1/sessions</code> — newest first. Pagination
            is by cursor: pass <code className="font-mono text-xs">limit</code> and the last id you
            saw as <code className="font-mono text-xs">starting_after</code>, and stop when{" "}
            <code className="font-mono text-xs">has_more</code> is false. There are no page numbers
            or totals.
          </p>
        </div>
        <select
          value={status}
          onChange={(event) => setStatus(event.target.value as "" | SessionStatus)}
          className="rounded border border-line-strong px-2 py-1 font-mono text-xs text-ink"
        >
          <option value="">all statuses</option>
          {(["queued", "processing", "processed", "failed"] as const).map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>

      <Card>
        {error ? (
          <p className="rounded bg-bad-soft p-3 font-mono text-xs text-bad">{error}</p>
        ) : loading ? (
          <Empty>Loading…</Empty>
        ) : sessions.length === 0 ? (
          <Empty>
            No sessions yet.{" "}
            <Link href="/submit" className="text-brand-ink underline">
              Submit one
            </Link>
            .
          </Empty>
        ) : (
          <div className="scroll-x">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-[11px] uppercase tracking-wide text-ink-faint">
                  <th className="pb-2 font-medium">id</th>
                  <th className="pb-2 font-medium">status</th>
                  <th className="pb-2 font-medium">source</th>
                  <th className="pb-2 font-medium">duration</th>
                  <th className="pb-2 font-medium">cost</th>
                  <th className="pb-2 font-medium">metadata</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((session) => (
                  <tr key={session.id} className="border-b border-line last:border-0">
                    <td className="py-2">
                      <Link
                        href={`/sessions/${session.id}`}
                        className="font-mono text-xs text-brand-ink underline"
                      >
                        {session.id}
                      </Link>
                    </td>
                    <td className="py-2">
                      <Badge tone={STATUS_TONE[session.status]}>{session.status}</Badge>
                    </td>
                    <td className="py-2 font-mono text-xs text-ink-soft">{session.source.type}</td>
                    <td className="py-2 font-mono text-xs text-ink-soft">
                      {formatDuration(session.duration_seconds)}
                    </td>
                    <td className="py-2 font-mono text-xs text-ink-soft">
                      {formatCents(session.cost_cents)}
                    </td>
                    <td className="py-2 font-mono text-[11px] text-ink-faint">
                      {Object.keys(session.metadata).length
                        ? Object.entries(session.metadata)
                            .map(([k, v]) => `${k}=${v}`)
                            .join(" ")
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-3 flex items-center gap-2">
          <Button variant="secondary" onClick={previous} disabled={cursors.length === 0 || loading}>
            Previous
          </Button>
          <Button variant="secondary" onClick={next} disabled={!hasMore || loading}>
            Next
          </Button>
          <span className="ml-auto font-mono text-[11px] text-ink-faint">
            has_more: {String(hasMore)}
          </span>
        </div>
      </Card>

      <WirePanel exchanges={exchanges} />
    </div>
  );
}
