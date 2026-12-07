"use client";

import { checkRosters, EXAMPLE_ROSTERS, teamNameFor } from "@/lib/hooper/rosters";
import { SIDES, type RostersInput, type SessionOptions } from "@/lib/hooper/types";
import { Badge, Field, inputClass } from "@/components/ui";

const pretty = (value: unknown) => JSON.stringify(value, null, 2);

/** Everything the demo can put in `rosters`, including what gets refused. */
const PRESETS: { label: string; value: unknown; note: string }[] = [
  {
    label: "League game",
    value: EXAMPLE_ROSTERS,
    note: "Both sides named, each player with your own id in metadata",
  },
  {
    label: "One side only",
    value: { recording: EXAMPLE_ROSTERS.recording },
    note: "A practice with one squad only needs recording",
  },
  {
    label: "7 and 07 (refused)",
    value: { recording: { players: [{ jersey: "7", name: "Ana" }, { jersey: "07", name: "Bea" }] } },
    note: "The same number twice on one team: Hooper could never tell them apart",
  },
  {
    label: "Empty (refused)",
    value: {},
    note: "An empty rosters object is refused with param: rosters",
  },
  {
    label: "Jersey 5A (refused)",
    value: { opponent: { players: [{ jersey: "5A" }] } },
    note: "A jersey is 1 to 3 digits, as a string",
  },
];

export type RostersState = { enabled: boolean; text: string };

export const INITIAL_ROSTERS: RostersState = { enabled: false, text: pretty(EXAMPLE_ROSTERS) };

/** The parsed rosters, or why the text isn't JSON. Undefined when not sent. */
export function parseRosters(
  state: RostersState,
): { ok: true; value: RostersInput | null | undefined } | { ok: false; message: string } {
  if (!state.enabled) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(state.text) as RostersInput };
  } catch {
    return { ok: false, message: "rosters is not valid JSON" };
  }
}

export function RostersEditor({
  state,
  onState,
  options,
}: {
  state: RostersState;
  onState: (next: RostersState) => void;
  options: Partial<SessionOptions>;
}) {
  const parsed = parseRosters(state);
  const refusal = parsed.ok ? checkRosters(parsed.value, options) : null;

  return (
    <div className="space-y-4">
      <label className="flex items-center gap-2 text-xs text-ink-soft">
        <input
          type="checkbox"
          checked={state.enabled}
          onChange={(event) => onState({ ...state, enabled: event.target.checked })}
        />
        Send <code className="font-mono">rosters</code>
      </label>

      {state.enabled ? (
        <>
          <Field
            label="rosters"
            hint="recording is your team, opponent the other. Each player: jersey (required), name, metadata. Your ids go in metadata, and come back on the matched players."
          >
            <textarea
              value={state.text}
              onChange={(event) => onState({ ...state, text: event.target.value })}
              rows={12}
              spellCheck={false}
              className={`${inputClass} resize-y`}
            />
          </Field>

          <div>
            <p className="mb-1.5 text-xs font-medium text-ink-soft">Try one</p>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  onClick={() => onState({ enabled: true, text: pretty(preset.value) })}
                  title={preset.note}
                  className="rounded border border-line-strong px-2 py-1 text-[11px] text-ink-soft transition hover:border-brand-ink hover:text-brand-ink"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded border border-line bg-surface-sunken p-3">
            {!parsed.ok ? (
              <p className="font-mono text-[11px] text-bad">{parsed.message}</p>
            ) : refusal ? (
              <p className="font-mono text-[11px] text-bad">
                {refusal.status} {refusal.code} · {refusal.message} (param: {refusal.param})
              </p>
            ) : (
              <div className="space-y-1.5">
                {SIDES.map((side) => {
                  const roster = parsed.value?.[side];
                  return (
                    <div key={side} className="flex flex-wrap items-center gap-2 text-xs">
                      <Badge tone={roster ? "info" : "neutral"}>{side}</Badge>
                      <span className="text-ink">{teamNameFor(side, parsed.value, options)}</span>
                      <span className="text-ink-faint">
                        {roster
                          ? `${roster.players.length} player${roster.players.length === 1 ? "" : "s"} to match by number`
                          : "no roster — players on this side come back unnamed"}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <p className="text-[11px] text-ink-faint">
            Matching needs numbers read, so rosters can&apos;t go with{" "}
            <code className="font-mono">jerseys: &quot;disabled&quot;</code>. With the default{" "}
            <code className="font-mono">auto</code>, your rosters keep numbers on when Hooper can&apos;t
            tell from the video; send <code className="font-mono">enabled</code> when you know the
            players wear them.
          </p>
        </>
      ) : (
        <p className="text-xs text-ink-faint">
          Send each team&apos;s players, and the players Hooper detects come back with your names and
          your own ids in <code className="font-mono">players[].metadata</code>, so you can follow a
          player across games.
        </p>
      )}
    </div>
  );
}
