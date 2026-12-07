"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { callApi } from "@/lib/browser-client";
import { formatCents, formatClock, formatDuration } from "@/lib/hooper/cost";
import { SIDES, type DeletedObject, type Player, type Session, type SessionStatus } from "@/lib/hooper/types";
import { WirePanel, useExchangeLog } from "@/components/WirePanel";
import { Badge, Button, Card, Empty, KeyValue } from "@/components/ui";
import { STATUS_TONE } from "../SessionsClient";
import { ShotsCard } from "./ShotsCard";

const STAGES: SessionStatus[] = ["queued", "processing", "processed"];

/**
 * Polling with backoff. A job runs for minutes to hours, and the API allows
 * 60 requests/minute per key — a naive 1-second poll left open would burn the
 * whole budget on one page.
 */
const POLL_START_MS = 3000;
const POLL_MAX_MS = 30000;

/** Your own id for a player, from the roster entry it matched. */
const PLAYER_ID_KEY = "player_id";

function playerLabel(player: Player | undefined): string {
  if (!player) return "—";
  const name = player.name ?? "unnamed";
  return player.jersey ? `${name} #${player.jersey}` : name;
}

export function SessionDetailClient({ sessionId }: { sessionId: string }) {
  const { exchanges, push } = useExchangeLog();
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [polling, setPolling] = useState(true);
  const [deleted, setDeleted] = useState(false);
  const delayRef = useRef(POLL_START_MS);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    const result = await callApi<Session>("GET", `/sessions/${sessionId}`);
    push(result.exchange);
    if (result.ok && result.data) {
      setSession(result.data);
      setError(null);
      return result.data;
    }
    if (result.error) setError(`${result.status} ${result.error.code}: ${result.error.message}`);
    return null;
  }, [push, sessionId]);

  useEffect(() => {
    let cancelled = false;

    async function tick() {
      const current = await load();
      if (cancelled) return;
      const terminal = current?.status === "processed" || current?.status === "failed";
      if (terminal || !polling) {
        setPolling(false);
        return;
      }
      delayRef.current = Math.min(delayRef.current * 1.5, POLL_MAX_MS);
      timerRef.current = setTimeout(tick, delayRef.current);
    }

    void tick();
    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
    // Intentionally keyed on the id alone — restarting the loop on every
    // `polling` flip would defeat the backoff.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const stageIndex = session
    ? session.status === "failed"
      ? 2
      : STAGES.indexOf(session.status)
    : -1;

  async function remove() {
    if (!window.confirm(`Delete ${sessionId}? It leaves the API and the Hooper app; nothing is refunded.`)) return;
    const result = await callApi<DeletedObject>("DELETE", `/sessions/${sessionId}`);
    push(result.exchange);
    if (result.ok) {
      setDeleted(true);
      setSession(null);
    } else if (result.error) {
      setError(`${result.status} ${result.error.code}: ${result.error.message}`);
    }
  }

  const pro = session?.model === "pro";
  const terminal = session?.status === "processed" || session?.status === "failed";
  const players = session?.players.data ?? [];
  const playerById = new Map(players.map((player) => [player.id, player]));
  // The docs' cross-game recipe: highlights grouped by *your* player id.
  const byYourId = new Map<string, number>();
  for (const highlight of session?.highlights.data ?? []) {
    const yourId = playerById.get(highlight.player ?? "")?.metadata[PLAYER_ID_KEY];
    if (yourId) byYourId.set(yourId, (byYourId.get(yourId) ?? 0) + 1);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/sessions" className="text-sm text-ink-faint hover:text-ink">
          ← Sessions
        </Link>
        <h1 className="font-mono text-lg font-semibold text-ink">{sessionId}</h1>
        {session ? <Badge tone={STATUS_TONE[session.status]}>{session.status}</Badge> : null}
        {polling ? <span className="text-[11px] text-ink-faint">polling with backoff…</span> : null}
        <Button variant="secondary" onClick={() => void load()} disabled={deleted}>
          Refresh
        </Button>
        {terminal ? (
          <Button variant="danger" onClick={() => void remove()} title="DELETE /v1/sessions/{id}">
            Delete session
          </Button>
        ) : null}
      </div>

      {deleted ? (
        <Card>
          <p className="text-sm text-ink-soft">
            Deleted. A read now answers <code className="font-mono">404</code> and the session is gone
            from the group&apos;s feed in the Hooper app. Nothing is refunded: its usage row and events
            stay. It isn&apos;t a data erasure; for that, email support@hooper.gg.
          </p>
        </Card>
      ) : null}

      {error ? (
        <Card>
          <p className="rounded bg-bad-soft p-3 font-mono text-xs text-bad">{error}</p>
        </Card>
      ) : null}

      {session ? (
        <>
          <Card title="Lifecycle">
            <div className="flex items-center gap-2">
              {STAGES.map((stage, index) => {
                const failed = session.status === "failed" && index === 2;
                const reached = index <= stageIndex;
                return (
                  <div key={stage} className="flex flex-1 items-center gap-2">
                    <div className="flex-1">
                      <div
                        className={`h-1.5 rounded ${
                          failed ? "bg-bad" : reached ? "bg-ok" : "bg-surface-sunken"
                        }`}
                      />
                      <p
                        className={`mt-1 font-mono text-[11px] ${
                          failed ? "text-bad" : reached ? "text-ink" : "text-ink-faint"
                        }`}
                      >
                        {failed ? "failed" : stage}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-xs text-ink-soft">
              {session.status === "queued"
                ? "Accepted, and a hold placed. Nothing for you to do — wait for the webhook, or poll this endpoint."
                : session.status === "processing"
                  ? "Hooper has the video. It measured it first and resized the hold to its real cost; now it's analysing. Usually minutes; a full game can take longer."
                  : session.status === "processed"
                    ? "Done. highlights, shots, players and totals are filled in, and the hold settled at the measured length."
                    : "Done, unsuccessfully. The hold was voided, so this job cost nothing. error.code says why."}
            </p>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Session">
              <KeyValue
                rows={[
                  ["status", session.status],
                  ["group", session.group ?? "—"],
                  ["source", `${session.source.type}${session.source.url ? ` · ${session.source.url}` : ""}`],
                  ["model", session.model ?? "— (set once processed)"],
                  ["fps · bitrate", `${session.fps} · ${session.bitrate}`],
                  ["region", session.region ?? "—"],
                  ["run_version", String(session.run_version ?? "—")],
                  [
                    "duration",
                    session.duration_seconds === null
                      ? "— (measured once processed)"
                      : `${formatDuration(session.duration_seconds)}${session.branding.cover ? " (includes the 5 s cover)" : ""}`,
                  ],
                  [
                    "cost",
                    `${formatCents(session.cost_cents)}${session.region_fee_cents ? ` (of which region fee ${formatCents(session.region_fee_cents)})` : ""}`,
                  ],
                  [
                    "branding",
                    <span key="branding" className="inline-flex gap-1.5">
                      <Badge tone={session.branding.cover ? "info" : "neutral"}>
                        cover {String(session.branding.cover)}
                      </Badge>
                      <Badge tone={session.branding.logo ? "info" : "neutral"}>
                        logo {String(session.branding.logo)}
                      </Badge>
                    </span>,
                  ],
                  [
                    "created",
                    session.created ? new Date(session.created * 1000).toLocaleString() : "—",
                  ],
                ]}
              />
            </Card>

            <Card
              title="metadata"
              subtitle="Echoed back exactly as sent — how you match a session to your own records"
            >
              {Object.keys(session.metadata).length ? (
                <KeyValue rows={Object.entries(session.metadata).map(([k, v]) => [k, v])} />
              ) : (
                <p className="text-sm text-ink-faint">
                  None sent. Put your own match or game id here at submit time and it comes back on
                  every read and inside every webhook, so you never need a mapping table.
                </p>
              )}
            </Card>
          </div>

          <Card
            title="teams"
            subtitle="team_id 1 is recording, 2 is opponent. The names and your team ids come from rosters or the team-name options."
          >
            <div className="grid gap-3 sm:grid-cols-2">
              {SIDES.map((side, index) => {
                const team = session.teams[side];
                return (
                  <div key={side} className="rounded border border-line p-3">
                    <div className="flex items-center gap-2">
                      <Badge tone="info">team_id {index + 1}</Badge>
                      <span className="font-mono text-[11px] text-ink-faint">{side}</span>
                    </div>
                    <p className="mt-1.5 text-sm font-medium text-ink">{team.name ?? "—"}</p>
                    <p className="mt-1 font-mono text-[11px] text-ink-faint">
                      {Object.keys(team.metadata).length
                        ? Object.entries(team.metadata)
                            .map(([k, v]) => `${k}=${v}`)
                            .join(" ")
                        : "metadata: {}"}
                    </p>
                  </div>
                );
              })}
            </div>
          </Card>

          {session.error ? (
            <Card title="Error">
              <div className="rounded bg-bad-soft p-3">
                <p className="font-mono text-xs text-bad">
                  {session.error.code}
                  {session.error.param ? ` · param: ${session.error.param}` : ""}
                </p>
                <p className="mt-1 text-sm text-bad">{session.error.message}</p>
              </div>
              <p className="mt-2 text-xs text-ink-soft">
                A failed job voids its hold, so this session cost {formatCents(0)}.{" "}
                {session.error.param
                  ? `Fix ${session.error.param} and resubmit.`
                  : session.error.code === "insufficient_credits"
                    ? "Add credit and resubmit; an uploaded file is kept, so the same upload_id works."
                    : "Reprocessing is a new submit and a new hold."}
              </p>
            </Card>
          ) : null}

          {session.status === "processed" ? (
            <>
              {session.totals ? (
                <Card title="totals" subtitle="The box score summed over every player">
                  <div className="grid gap-3 sm:grid-cols-4">
                    {[
                      ["Points", String(session.totals.points)],
                      ["Two-pointers", `${session.totals.fg_2pt_make}/${session.totals.fg_2pt_att}`],
                      ["Three-pointers", `${session.totals.fg_3pt_make}/${session.totals.fg_3pt_att}`],
                      ["Free throws", `${session.totals.ft_make}/${session.totals.ft_att}`],
                      ...(pro
                        ? [
                            ["Rebounds (off / def)", `${session.totals.rebound} (${session.totals.oreb} / ${session.totals.dreb})`],
                            ["Blocks", String(session.totals.block)],
                            ["Steals", String(session.totals.steal)],
                            ["Turnovers", String(session.totals.turnover)],
                          ]
                        : []),
                    ].map(([label, value]) => (
                      <div key={label} className="rounded border border-line p-3">
                        <p className="text-xs text-ink-faint">{label}</p>
                        <p className="mt-1 text-xl font-semibold text-ink">{value}</p>
                      </div>
                    ))}
                  </div>
                </Card>
              ) : null}

              <Card
                title="players"
                subtitle={`${session.players.total_count ?? players.length} detected. A matched player carries your roster name and metadata; the rest come back unnamed with metadata {}.`}
              >
                {players.length === 0 ? (
                  <Empty>No players detected.</Empty>
                ) : (
                  <div className="scroll-x">
                    <table className="w-full min-w-[680px] text-left text-sm">
                      <thead>
                        <tr className="border-b border-line text-[11px] uppercase text-ink-faint">
                          <th className="pb-2 font-medium">id</th>
                          <th className="pb-2 font-medium">name</th>
                          <th className="pb-2 font-medium">jersey</th>
                          <th className="pb-2 font-medium">team_name</th>
                          <th className="pb-2 font-medium">metadata</th>
                          <th className="pb-2 font-medium">pts</th>
                          <th className="pb-2 font-medium">ast</th>
                          <th className="pb-2 font-medium">reb</th>
                          {pro ? (
                            <>
                              <th className="pb-2 font-medium">oreb</th>
                              <th className="pb-2 font-medium">dreb</th>
                              <th className="pb-2 font-medium">blk</th>
                              <th className="pb-2 font-medium">stl</th>
                              <th className="pb-2 font-medium">tov</th>
                            </>
                          ) : null}
                        </tr>
                      </thead>
                      <tbody>
                        {players.map((player) => (
                          <tr key={player.id} className="border-b border-line last:border-0">
                            <td className="py-1.5 font-mono text-[11px] text-ink-faint">{player.id}</td>
                            <td className="py-1.5 text-xs">
                              {player.name ?? <span className="text-ink-faint">unnamed</span>}
                            </td>
                            <td className="py-1.5 font-mono text-xs">{player.jersey ? `#${player.jersey}` : "—"}</td>
                            <td className="py-1.5 text-xs text-ink-soft">{player.team_name ?? "—"}</td>
                            <td className="py-1.5 font-mono text-[11px] text-ink-soft">
                              {Object.keys(player.metadata).length
                                ? Object.entries(player.metadata)
                                    .map(([k, v]) => `${k}=${v}`)
                                    .join(" ")
                                : "{}"}
                            </td>
                            <td className="py-1.5 font-mono text-xs">{player.stats.points}</td>
                            <td className="py-1.5 font-mono text-xs">{player.stats.assist}</td>
                            <td className="py-1.5 font-mono text-xs">{player.stats.rebound}</td>
                            {pro
                              ? (["oreb", "dreb", "block", "steal", "turnover"] as const).map((stat) => (
                                  <td key={stat} className="py-1.5 font-mono text-xs">
                                    {player.stats[stat]}
                                  </td>
                                ))
                              : null}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>

              {pro ? (
                <Card
                  title="dead_time"
                  subtitle="pro only: stretches with no live play, so a player can skip them"
                >
                  {session.dead_time.length === 0 ? (
                    <Empty>No dead time found.</Empty>
                  ) : (
                    <ul className="flex flex-wrap gap-2">
                      {session.dead_time.map((segment) => (
                        <li
                          key={`${segment.state}-${segment.start_seconds}`}
                          className="rounded border border-line px-2 py-1 font-mono text-[11px] text-ink-soft"
                        >
                          {segment.state} {formatClock(segment.start_seconds)}–{formatClock(segment.end_seconds)}
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              ) : null}

              <ShotsCard
                sessionId={sessionId}
                players={playerById}
                pro={pro}
                onExchange={push}
                onChanged={() => void load()}
              />

              <Card
                title="highlights"
                subtitle={`${session.highlights.total_count ?? session.highlights.data.length} clips. highlight.player is a plr_ id in players; its metadata is your id, the one that stays the same across games.`}
              >
                {session.highlights.data.length === 0 ? (
                  <Empty>No highlights.</Empty>
                ) : (
                  <>
                    <div className="scroll-x">
                      <table className="w-full min-w-[560px] text-left text-sm">
                        <thead>
                          <tr className="border-b border-line text-[11px] uppercase text-ink-faint">
                            <th className="pb-2 font-medium">id</th>
                            <th className="pb-2 font-medium">player</th>
                            <th className="pb-2 font-medium">your id</th>
                            <th className="pb-2 font-medium">length</th>
                            <th className="pb-2 font-medium">video</th>
                          </tr>
                        </thead>
                        <tbody>
                          {session.highlights.data.map((highlight) => {
                            const player = playerById.get(highlight.player ?? "");
                            return (
                              <tr key={highlight.id} className="border-b border-line last:border-0">
                                <td className="py-1.5 font-mono text-[11px] text-ink-faint">{highlight.id}</td>
                                <td className="py-1.5 text-xs">{playerLabel(player)}</td>
                                <td className="py-1.5 font-mono text-[11px] text-ink-soft">
                                  {player?.metadata[PLAYER_ID_KEY] ?? "—"}
                                </td>
                                <td className="py-1.5 font-mono text-xs">
                                  {highlight.length_seconds !== null ? `${highlight.length_seconds}s` : "—"}
                                </td>
                                <td className="py-1.5">
                                  {highlight.video.default ? (
                                    <a
                                      href={highlight.video.default}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="font-mono text-[11px] text-brand-ink underline"
                                    >
                                      open
                                    </a>
                                  ) : (
                                    "—"
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {byYourId.size ? (
                      <p className="mt-3 font-mono text-[11px] text-ink-faint">
                        by your {PLAYER_ID_KEY}:{" "}
                        {[...byYourId.entries()].map(([id, count]) => `${id} → ${count}`).join(" · ")}
                      </p>
                    ) : null}
                    {session.highlights.has_more ? (
                      <p className="mt-2 text-[11px] text-ink-faint">
                        More than the first {session.highlights.data.length}: page{" "}
                        <code className="font-mono">{session.highlights.url}</code> with limit / offset.
                      </p>
                    ) : null}
                  </>
                )}
              </Card>

              <Card
                title="video and artifacts"
                subtitle="Signed links that expire in 7 to 14 days: store the session id, not the URL, and read the session again for fresh ones"
              >
                <KeyValue
                  rows={[
                    ["video.url", session.video.url ?? "—"],
                    ["video.preview_url", session.video.preview_url ?? "—"],
                    [
                      "resolution",
                      session.video.width ? `${session.video.width}×${session.video.height} @ ${session.video.fps} fps` : "—",
                    ],
                    ...Object.entries(session.artifacts).map(
                      ([name, url]) => [`artifacts.${name}`, url ?? "—"] as [string, string],
                    ),
                  ]}
                />
              </Card>
            </>
          ) : null}
        </>
      ) : null}

      <WirePanel exchanges={exchanges} />
    </div>
  );
}
