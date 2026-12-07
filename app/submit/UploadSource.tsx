"use client";

import { useRef, useState } from "react";
import { callApi, type BrowserExchange } from "@/lib/browser-client";
import {
  ACCEPTED_CONTENT_TYPES,
  DEFAULT_CHUNK_SIZE,
  MAX_UPLOAD_BYTES,
  contentTypeFor,
  formatBytes,
  probeCommittedBytes,
  readVideoDuration,
  uploadChunked,
  uploadSingleShot,
  type UploadProgress,
} from "@/lib/hooper/upload";
import type { Upload } from "@/lib/hooper/types";
import { Badge, Button, Field, inputClass } from "@/components/ui";

export type UploadState = {
  uploadId: string | null;
  sizeBytes: number | null;
  complete: boolean;
  /** The length the file states, as a browser player reads it. Hooper reads the same header. */
  statedSeconds?: number | null;
  fileName?: string;
};

type Strategy = "chunked" | "single" | "interrupt";

const STRATEGIES: { value: Strategy; label: string; hint: string }[] = [
  {
    value: "chunked",
    label: "Chunked, with progress",
    hint: "What most integrations want: PUT in 256 KiB-aligned chunks, each answering 308 until the last. Gives you a real progress bar and survives a dropped connection.",
  },
  {
    value: "single",
    label: "Single request",
    hint: "PUT the whole file at once. Fine for small files and the least code, but a dropped connection means starting over.",
  },
  {
    value: "interrupt",
    label: "Chunked, connection drops",
    hint: "The reason to upload in chunks. Aborts part-way, asks storage how many bytes it already holds, and continues from there instead of re-sending.",
  },
];

/**
 * The three upload paths. Bytes go from the browser straight to the storage
 * URL — never through this app, never through Hooper's API server.
 */
export function UploadSource({
  state,
  onState,
  onExchange,
}: {
  state: UploadState;
  onState: (next: UploadState) => void;
  onExchange: (exchange: BrowserExchange) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [statedSeconds, setStatedSeconds] = useState<number | null>(null);
  const [strategy, setStrategy] = useState<Strategy>("chunked");
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const note = (line: string) => setLog((current) => [...current, line]);

  async function run() {
    if (!file) return;
    const contentType = contentTypeFor(file);
    if (!contentType) {
      setError("Only .mp4 (video/mp4) and .mov (video/quicktime) are accepted.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(`File is ${formatBytes(file.size)}; an upload can be at most 20 GB.`);
      return;
    }
    const meta = { statedSeconds, fileName: file.name };

    setBusy(true);
    setError(null);
    setLog([]);
    setProgress(null);
    onState({ uploadId: null, sizeBytes: file.size, complete: false, ...meta });

    // 1. Ask Hooper for a resumable session. `size` and `content_type` are
    //    baked into it — the PUT must match both exactly.
    const created = await callApi<Upload>("POST", "/uploads", {
      body: { filename: file.name, content_type: contentType, size: file.size },
    });
    onExchange(created.exchange);
    if (!created.ok || !created.data) {
      setError(created.error ? `${created.error.code}: ${created.error.message}` : "Upload session failed");
      setBusy(false);
      return;
    }
    const upload = created.data;
    note(`session ${upload.id} created for ${formatBytes(file.size)} (${contentType})`);
    onState({ uploadId: upload.id, sizeBytes: file.size, complete: false, ...meta });

    try {
      if (strategy === "single") {
        await uploadSingleShot(upload.upload_url, file, contentType, setProgress);
        note("single PUT accepted");
      } else if (strategy === "chunked") {
        await uploadChunked(upload.upload_url, file, {
          chunkSize: DEFAULT_CHUNK_SIZE,
          onProgress: setProgress,
        });
        note("all chunks accepted");
      } else {
        // Deliberately drop the connection after the first chunk, then
        // recover the way a real client must.
        const controller = new AbortController();
        abortRef.current = controller;
        let chunks = 0;
        try {
          await uploadChunked(upload.upload_url, file, {
            chunkSize: DEFAULT_CHUNK_SIZE,
            onProgress: (p) => {
              setProgress(p);
              chunks = p.chunk ?? 0;
              if (chunks >= 1) controller.abort();
            },
            signal: controller.signal,
          });
        } catch (abortError) {
          if ((abortError as Error).name !== "AbortError") throw abortError;
          note("connection dropped mid-upload");
        }
        const { complete, resumeAt } = await probeCommittedBytes(upload.upload_url, file.size);
        note(`storage already holds ${formatBytes(resumeAt)} — resuming from byte ${resumeAt}`);
        if (!complete) {
          await uploadChunked(upload.upload_url, file, {
            chunkSize: DEFAULT_CHUNK_SIZE,
            startAt: resumeAt,
            onProgress: setProgress,
          });
        }
        note("resumed and completed");
      }
      onState({ uploadId: upload.id, sizeBytes: file.size, complete: true, ...meta });
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : String(uploadError));
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  return (
    <div className="space-y-4">
      <Field
        label="Video file"
        hint={`${Object.keys(ACCEPTED_CONTENT_TYPES).join(" or ")}, up to 2K. A session takes up to 10 GB (20 GB with fps 60). Uploading is free; the bytes go straight from this browser to storage, never through this app or Hooper's API.`}
      >
        <input
          type="file"
          accept=".mp4,.mov,video/mp4,video/quicktime"
          onChange={(event) => {
            const picked = event.target.files?.[0] ?? null;
            setFile(picked);
            setStatedSeconds(null);
            if (picked) void readVideoDuration(picked).then(setStatedSeconds);
            onState({ uploadId: null, sizeBytes: null, complete: false });
            setProgress(null);
            setLog([]);
          }}
          className="w-full text-xs text-ink-soft file:mr-3 file:rounded file:border file:border-line-strong file:bg-surface file:px-2 file:py-1 file:text-xs file:text-ink"
        />
      </Field>

      {file ? (
        <p className="font-mono text-[11px] text-ink-faint">
          {file.name} · {formatBytes(file.size)} · {contentTypeFor(file) ?? "unsupported type"}
          {statedSeconds !== null ? ` · states ${Math.round(statedSeconds)} s` : ""}
        </p>
      ) : null}

      <Field label="How to send the bytes" hint={STRATEGIES.find((s) => s.value === strategy)?.hint}>
        <select
          value={strategy}
          onChange={(event) => setStrategy(event.target.value as Strategy)}
          className={inputClass}
        >
          {STRATEGIES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </Field>

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => void run()} disabled={!file || busy}>
          {busy ? "Uploading…" : "Get an upload URL, then send the file"}
        </Button>
        {state.uploadId ? <Badge tone={state.complete ? "ok" : "warn"}>{state.uploadId}</Badge> : null}
        {state.uploadId && !state.complete ? (
          <span className="text-[11px] text-warn">
            upload not finished — submitting now returns 409 upload_incomplete
          </span>
        ) : null}
      </div>

      {progress ? (
        <div>
          <div className="h-1.5 w-full overflow-hidden rounded bg-surface-sunken">
            <div
              className="h-full bg-brand transition-all"
              style={{ width: `${Math.round(progress.fraction * 100)}%` }}
            />
          </div>
          <p className="mt-1 font-mono text-[11px] text-ink-faint">
            {formatBytes(progress.uploadedBytes)} / {formatBytes(progress.totalBytes)}
            {progress.chunk !== null ? ` · chunk ${progress.chunk}` : ""}
            {progress.note ? ` · ${progress.note}` : ""}
          </p>
        </div>
      ) : null}

      {log.length > 0 ? (
        <pre className="rounded bg-surface-sunken p-2 text-[11px] text-ink-soft">
          {log.join("\n")}
        </pre>
      ) : null}

      {error ? <p className="rounded bg-bad-soft p-2 font-mono text-[11px] text-bad">{error}</p> : null}
    </div>
  );
}
