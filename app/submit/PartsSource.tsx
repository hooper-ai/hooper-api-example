"use client";

import { checkParts, deriveSource, MAX_PARTS } from "@/lib/hooper/source";
import { formatBytes } from "@/lib/hooper/upload";
import type { SingleSourceInput } from "@/lib/hooper/types";
import { Badge, Button, inputClass } from "@/components/ui";

/** One finished upload on this page, available as a part. */
export type UploadRecord = { id: string; sizeBytes: number; statedSeconds: number | null; fileName?: string };

export type PartRow =
  | { kind: "upload"; uploadId: string }
  | { kind: "url"; declared: "" | "url" | "veo"; url: string };

export function buildParts(rows: PartRow[]): SingleSourceInput[] {
  return rows.map((row) =>
    row.kind === "upload"
      ? { type: "upload", upload_id: row.uploadId }
      : row.declared === "veo"
        ? { type: "veo", url: row.url }
        : row.declared === "url"
          ? { type: "url", url: row.url }
          : { url: row.url },
  );
}

const SAMPLE_PARTS: PartRow[] = [
  { kind: "url", declared: "url", url: "https://cdn.example.com/games/2026-08-26-first-half.mp4" },
  { kind: "url", declared: "url", url: "https://cdn.example.com/games/2026-08-26-second-half.mp4" },
];

/**
 * One game recorded as several videos: halves, quarters, a camera that
 * restarted. Each part is a source in its own right — an upload, a URL or a
 * Veo link — and Hooper joins them, in this order, into one session.
 */
export function PartsSource({
  rows,
  onRows,
  uploads,
}: {
  rows: PartRow[];
  onRows: (next: PartRow[]) => void;
  uploads: UploadRecord[];
}) {
  const problem = rows.length ? checkParts(buildParts(rows)) : null;
  const unused = uploads.filter((u) => !rows.some((row) => row.kind === "upload" && row.uploadId === u.id));

  const update = (index: number, next: PartRow) => onRows(rows.map((row, i) => (i === index ? next : row)));
  const move = (index: number, by: -1 | 1) => {
    const target = index + by;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    [next[index], next[target]] = [next[target], next[index]];
    onRows(next);
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-ink-soft">
        2 to {MAX_PARTS} videos, in play order. They can differ in resolution, frame rate and
        orientation; Hooper joins them into one 30 fps video, processed as{" "}
        <code className="font-mono">panning</code> unless you say otherwise. Highlights are cut at{" "}
        <code className="font-mono">standard</code> bitrate, so <code className="font-mono">fps: 60</code>{" "}
        and <code className="font-mono">bitrate: &quot;original&quot;</code> are refused here.
      </p>

      {rows.length === 0 ? (
        <p className="text-xs text-ink-faint">No parts yet. Add a link, or upload files on the first tab and add them here.</p>
      ) : (
        <ol className="space-y-2">
          {rows.map((row, index) => {
            const at = `source.parts.${index}`;
            const derived =
              row.kind === "upload"
                ? deriveSource({ declared: "upload", uploadId: row.uploadId, at })
                : deriveSource({ declared: row.declared, url: row.url, at });
            const record = row.kind === "upload" ? uploads.find((u) => u.id === row.uploadId) : undefined;
            return (
              <li key={index} className="rounded border border-line p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[11px] text-ink-faint">{index}</span>
                  {row.kind === "upload" ? (
                    <span className="font-mono text-xs text-ink">
                      {row.uploadId}
                      {record ? (
                        <span className="text-ink-faint">
                          {" "}
                          · {record.fileName ?? "file"} · {formatBytes(record.sizeBytes)}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <>
                      <select
                        value={row.declared}
                        onChange={(event) => update(index, { ...row, declared: event.target.value as "" | "url" | "veo" })}
                        className={`${inputClass} w-auto`}
                        aria-label={`${at}.type`}
                      >
                        <option value="">(derive)</option>
                        <option value="url">url</option>
                        <option value="veo">veo</option>
                      </select>
                      <input
                        value={row.url}
                        onChange={(event) => update(index, { ...row, url: event.target.value })}
                        placeholder="https://cdn.example.com/game-part.mp4"
                        className={`${inputClass} min-w-0 flex-1`}
                        aria-label={`${at}.url`}
                      />
                    </>
                  )}
                  <div className="ml-auto flex gap-1">
                    <button className="px-1 text-xs text-ink-faint hover:text-ink" onClick={() => move(index, -1)} aria-label="Move up">
                      ↑
                    </button>
                    <button className="px-1 text-xs text-ink-faint hover:text-ink" onClick={() => move(index, 1)} aria-label="Move down">
                      ↓
                    </button>
                    <button
                      className="px-1 text-xs text-bad hover:opacity-80"
                      onClick={() => onRows(rows.filter((_, i) => i !== index))}
                      aria-label="Remove part"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                <p className="mt-1 text-[11px] text-ink-faint">
                  <Badge tone={derived.error ? "bad" : "info"}>{derived.resolved}</Badge> {derived.reason}
                </p>
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          onClick={() => onRows([...rows, { kind: "url", declared: "", url: "" }])}
          disabled={rows.length >= MAX_PARTS}
        >
          Add a link
        </Button>
        {unused.map((upload) => (
          <Button
            key={upload.id}
            variant="secondary"
            onClick={() => onRows([...rows, { kind: "upload", uploadId: upload.id }])}
            disabled={rows.length >= MAX_PARTS}
          >
            Add {upload.fileName ?? upload.id}
          </Button>
        ))}
        {rows.length === 0 ? (
          <Button variant="secondary" onClick={() => onRows(SAMPLE_PARTS)}>
            Two halves (example)
          </Button>
        ) : null}
      </div>

      {problem ? (
        <p className="rounded bg-bad-soft p-2 font-mono text-[11px] text-bad">
          400 {problem.code} · {problem.message} (param: {problem.param})
        </p>
      ) : null}
    </div>
  );
}
