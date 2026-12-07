"use client";

import { useMemo, useState } from "react";

/** Clipboard API needs a secure context; fall back for plain-http hosts. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function CopyButton({ text, label = "copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <button
      onClick={async () => {
        const ok = await copyText(text);
        setState(ok ? "copied" : "failed");
        setTimeout(() => setState("idle"), 1400);
      }}
      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition ${
        state === "copied"
          ? "border-ok bg-ok-soft text-ok"
          : state === "failed"
            ? "border-bad bg-bad-soft text-bad"
            : "border-line bg-surface text-ink-faint hover:border-line-strong hover:text-ink"
      }`}
    >
      {state === "copied" ? "copied" : state === "failed" ? "failed" : label}
    </button>
  );
}

/** A scrollable code panel with a copy button pinned to its top-right. */
export function CodeBlock({
  text,
  maxHeightClass = "max-h-80",
  tone = "ink",
}: {
  text: string;
  maxHeightClass?: string;
  tone?: "ink" | "soft";
}) {
  return (
    <div className="relative">
      <div className="absolute right-1.5 top-1.5 z-10">
        <CopyButton text={text} />
      </div>
      <div className={`scroll-x overflow-y-auto rounded bg-surface-sunken p-2 ${maxHeightClass}`}>
        <pre className={`pr-14 ${tone === "soft" ? "text-ink-soft" : "text-ink"}`}>{text}</pre>
      </div>
    </div>
  );
}

/**
 * JSON, indented for reading, with a toggle back to the exact bytes.
 *
 * The distinction matters for webhooks: a signature is computed over the raw
 * body, so the indented view is a convenience and the raw view is the thing
 * you actually verify. Copy always takes whichever is on screen.
 */
export function JsonBlock({
  raw,
  maxHeightClass = "max-h-80",
  allowRaw = true,
}: {
  raw: string;
  maxHeightClass?: string;
  allowRaw?: boolean;
}) {
  const [showRaw, setShowRaw] = useState(false);

  const formatted = useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      return null; // not JSON — there is nothing to format
    }
  }, [raw]);

  const canToggle = allowRaw && formatted !== null && formatted !== raw;
  const shown = showRaw || formatted === null ? raw : formatted;

  return (
    <div className="relative">
      <div className="absolute right-1.5 top-1.5 z-10 flex gap-1">
        {canToggle ? (
          <button
            onClick={() => setShowRaw((current) => !current)}
            className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-faint transition hover:border-line-strong hover:text-ink"
            title={
              showRaw
                ? "Show it indented for reading"
                : "Show the exact bytes — this is what the signature covers"
            }
          >
            {showRaw ? "formatted" : "raw"}
          </button>
        ) : null}
        <CopyButton text={shown} />
      </div>
      <div className={`scroll-x overflow-y-auto rounded bg-surface-sunken p-2 ${maxHeightClass}`}>
        <pre className="pr-24 text-ink">{shown}</pre>
      </div>
    </div>
  );
}
