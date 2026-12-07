"use client";

import { useCallback, useEffect, useState } from "react";
import { callApi, type BrowserExchange } from "@/lib/browser-client";
import { formatClock } from "@/lib/hooper/cost";
import type {
  ConfidenceLevel,
  CreateShotCorrectionBody,
  ListEnvelope,
  Player,
  Shot,
  ShotCorrection,
} from "@/lib/hooper/types";
import { Badge, Button, Card, Empty, type Tone } from "@/components/ui";

const CONFIDENCE_TONE: Record<ConfidenceLevel, Tone> = { low: "warn", medium: "neutral", high: "ok" };

function Confidence({ label, level }: { label: string; level: ConfidenceLevel | null }) {
  if (!level) return null;
  return (
    <Badge tone={CONFIDENCE_TONE[level]}>
      {label} {level}
    </Badge>
  );
}

function who(players: Map<string, Player>, id: string | null): string {
  if (!id) return "—";
  const player = players.get(id);
  if (!player) return id;
  const name = player.name ?? "unnamed";
  return player.jersey ? `${name} #${player.jersey}` : name;
}

/**
 * The shots, with the three decisions a reviewer makes about one: it's right,
 * it's wrong in some way, or it isn't a shot. Each decision is a
 * `POST …/shots/{id}/corrections`; Hooper updates the shot, the box scores
 * and the totals, and the latest `verified_at` wins if two reviewers disagree.
 */
export function ShotsCard({
  sessionId,
  players,
  pro,
  onExchange,
  onChanged,
}: {
  sessionId: string;
  players: Map<string, Player>;
  pro: boolean;
  onExchange: (exchange: BrowserExchange) => void;
  onChanged: () => void;
}) {
  const [shots, setShots] = useState<Shot[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<{ shot: string; items: ShotCorrection[] } | null>(null);

  const load = useCallback(async () => {
    const result = await callApi<ListEnvelope<Shot>>("GET", `/sessions/${sessionId}/shots`, {
      query: { limit: 100, deleted: showDeleted ? "true" : undefined },
    });
    onExchange(result.exchange);
    if (result.ok && result.data) {
      setShots(result.data.data);
      setHasMore(result.data.has_more);
    }
  }, [onExchange, sessionId, showDeleted]);

  useEffect(() => {
    void load();
  }, [load]);

  async function correct(shot: Shot, body: Omit<CreateShotCorrectionBody, "verified_at">) {
    setBusy(shot.id);
    setError(null);
    const result = await callApi<ShotCorrection>("POST", `/sessions/${sessionId}/shots/${shot.id}/corrections`, {
      // verified_at: when your reviewer decided. Send it from where the
      // decision was made, not when the request happens to go out.
      body: { ...body, verified_at: Math.floor(Date.now() / 1000) },
      // A retry with the same key records the decision once.
      idempotencyKey: crypto.randomUUID(),
    });
    onExchange(result.exchange);
    if (!result.ok && result.error) {
      setError(
        `${result.status} ${result.error.code}: ${result.error.message}${result.error.param ? ` (param: ${result.error.param})` : ""}`,
      );
    }
    await load();
    onChanged();
    setBusy(null);
  }

  async function showHistory(shot: Shot) {
    if (history?.shot === shot.id) {
      setHistory(null);
      return;
    }
    const result = await callApi<ListEnvelope<ShotCorrection>>(
      "GET",
      `/sessions/${sessionId}/shots/${shot.id}/corrections`,
    );
    onExchange(result.exchange);
    if (result.ok && result.data) setHistory({ shot: shot.id, items: result.data.data });
  }

  return (
    <Card
      title="shots"
      subtitle="GET /v1/sessions/{id}/shots · each row's buttons send a correction, and the stats above follow"
      actions={
        <label className="flex items-center gap-1.5 text-xs text-ink-soft">
          <input type="checkbox" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} />
          deleted=true
        </label>
      }
    >
      {error ? <p className="mb-3 rounded bg-bad-soft p-2 font-mono text-[11px] text-bad">{error}</p> : null}
      {shots.length === 0 ? (
        <Empty>{showDeleted ? "No shots set aside." : "No shots."}</Empty>
      ) : (
        <div className="scroll-x">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] uppercase text-ink-faint">
                <th className="pb-2 font-medium">#</th>
                <th className="pb-2 font-medium">at</th>
                <th className="pb-2 font-medium">rim</th>
                <th className="pb-2 font-medium">result</th>
                <th className="pb-2 font-medium">scorer</th>
                <th className="pb-2 font-medium">assist / rebound{pro ? " / block" : ""}</th>
                <th className="pb-2 font-medium">confidence</th>
                <th className="pb-2 font-medium">review</th>
              </tr>
            </thead>
            <tbody>
              {shots.map((shot) => (
                <FragmentRow
                  key={shot.id}
                  shot={shot}
                  players={players}
                  pro={pro}
                  busy={busy === shot.id}
                  history={history?.shot === shot.id ? history.items : null}
                  onConfirm={() => void correct(shot, { type: "confirmed" })}
                  onFlip={() =>
                    void correct(shot, {
                      type: "corrected",
                      original: { made: shot.made ?? undefined },
                      corrected: { made: !shot.made },
                    })
                  }
                  onDelete={() => void correct(shot, { type: "deleted" })}
                  onHistory={() => void showHistory(shot)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {hasMore ? (
        <p className="mt-2 text-[11px] text-ink-faint">
          More than {shots.length}: page with <code className="font-mono">starting_after</code>.
        </p>
      ) : null}
      <p className="mt-3 border-t border-line pt-3 text-xs text-ink-soft">
        <strong className="text-ink">confidence</strong> rates each call Hooper made; a{" "}
        <code className="font-mono">low</code> is the one to put in front of a reviewer first. A
        deleted shot leaves the stats and moves to <code className="font-mono">?deleted=true</code>;
        a later <code className="font-mono">confirmed</code> or{" "}
        <code className="font-mono">corrected</code> brings it back.
      </p>
    </Card>
  );
}

function FragmentRow({
  shot,
  players,
  pro,
  busy,
  history,
  onConfirm,
  onFlip,
  onDelete,
  onHistory,
}: {
  shot: Shot;
  players: Map<string, Player>;
  pro: boolean;
  busy: boolean;
  history: ShotCorrection[] | null;
  onConfirm: () => void;
  onFlip: () => void;
  onDelete: () => void;
  onHistory: () => void;
}) {
  const result =
    shot.made === null
      ? "—"
      : `${shot.made ? "make" : "miss"}${shot.is_free_throw ? " FT" : shot.is_three_point ? " 3" : " 2"}${shot.made && shot.points ? ` +${shot.points}` : ""}`;
  return (
    <>
      <tr className="border-b border-line align-top last:border-0">
        <td className="py-1.5 font-mono text-[11px] text-ink-faint">
          {shot.index ?? "—"}
          <div className="text-[10px]">{shot.id}</div>
        </td>
        <td className="py-1.5 font-mono text-xs">{shot.start_seconds !== null ? formatClock(shot.start_seconds) : "—"}</td>
        <td className="py-1.5 font-mono text-xs">{shot.rim_seconds !== null ? formatClock(shot.rim_seconds) : "—"}</td>
        <td className="py-1.5 font-mono text-xs">
          {shot.deleted ? <Badge tone="bad">deleted</Badge> : result}
        </td>
        <td className="py-1.5 text-xs">{who(players, shot.players.scorer)}</td>
        <td className="py-1.5 text-xs text-ink-soft">
          {who(players, shot.players.assister)} / {who(players, shot.players.rebounder)}
          {pro ? ` / ${who(players, shot.players.blocker)}` : ""}
        </td>
        <td className="py-1.5">
          <span className="flex flex-wrap gap-1">
            <Confidence label="made" level={shot.confidence.made} />
            <Confidence label="jersey" level={shot.confidence.jersey} />
            <Confidence label="team" level={shot.confidence.team} />
          </span>
        </td>
        <td className="py-1.5">
          <span className="flex flex-wrap gap-1">
            <Button variant="secondary" onClick={onConfirm} disabled={busy}>
              ✓
            </Button>
            {shot.made !== null ? (
              <Button variant="secondary" onClick={onFlip} disabled={busy} title="corrected: made flips">
                {shot.made ? "→ miss" : "→ make"}
              </Button>
            ) : null}
            {!shot.deleted ? (
              <Button variant="danger" onClick={onDelete} disabled={busy} title="deleted: not a shot">
                ✕
              </Button>
            ) : null}
            <Button variant="secondary" onClick={onHistory} disabled={busy} title="GET …/corrections">
              log
            </Button>
          </span>
        </td>
      </tr>
      {history ? (
        <tr className="border-b border-line bg-surface-sunken">
          <td colSpan={8} className="px-2 py-2 font-mono text-[11px] text-ink-soft">
            {history.length === 0
              ? "No corrections on this shot yet."
              : history.map((c) => (
                  <div key={c.id}>
                    {new Date(c.verified_at * 1000).toLocaleString()} · {c.type}
                    {c.corrected ? ` · ${JSON.stringify(c.corrected)}` : ""} · {c.id}
                  </div>
                ))}
          </td>
        </tr>
      ) : null}
    </>
  );
}
