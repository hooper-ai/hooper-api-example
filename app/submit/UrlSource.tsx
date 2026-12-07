"use client";

import { deriveSource } from "@/lib/hooper/source";
import { Badge, Field, inputClass } from "@/components/ui";

/** Everything the demo can put in `source.url`, including what gets refused. */
const PRESETS: { label: string; url: string; note: string }[] = [
  {
    label: "Public mp4",
    url: "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4",
    note: "Hooper downloads it, keeps its own copy, and transcodes if needed",
  },
  {
    label: "YouTube (rejected)",
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    note: "a web page, not the video file: 400 source_not_video",
  },
  {
    label: "Veo match page",
    url: "https://app.veo.co/matches/20260827-acme-vs-rivals-1a2b3c/",
    note: "app.veo.co → the Veo resolver, even when declared as url",
  },
  {
    label: "Veo CDN",
    url: "https://c.veocdn.com/some/match/video.mp4",
    note: "c.veocdn.com is the other Veo host",
  },
  { label: "http (rejected)", url: "http://cdn.example.com/match.mp4", note: "url must use https" },
  {
    label: "Credentials (rejected)",
    url: "https://user:pw@cdn.example.com/match.mp4",
    note: "url must not carry credentials",
  },
  {
    label: "Private host (rejected)",
    url: "https://localhost/match.mp4",
    note: "host resolves to a non-public address (SSRF guard)",
  },
];

export type UrlState = { url: string; declared: "" | "url" | "veo" };

export function UrlSource({
  state,
  onState,
}: {
  state: UrlState;
  onState: (next: UrlState) => void;
}) {
  const derivation = deriveSource({ declared: state.declared || undefined, url: state.url });

  return (
    <div className="space-y-4">
      <Field
        label="source.url"
        hint="A direct link to the MP4 or MOV, not a page that plays it. Hooper fetches it itself, so it must be public and send at least 1 MB/s. Its Content-Length is only checked against the size limit; it never sizes the hold."
      >
        <input
          value={state.url}
          onChange={(event) => onState({ ...state, url: event.target.value })}
          placeholder="https://cdn.customer.com/match.mp4"
          className={inputClass}
        />
      </Field>

      <Field
        label="source.type"
        hint="Optional — leave it out and Hooper works the type out from the host. Send it when you want a wrong guess rejected rather than quietly routed."
      >
        <select
          value={state.declared}
          onChange={(event) => onState({ ...state, declared: event.target.value as UrlState["declared"] })}
          className={inputClass}
        >
          <option value="">(omit — let the server derive)</option>
          <option value="url">url</option>
          <option value="veo">veo</option>
        </select>
      </Field>

      <div>
        <p className="mb-1.5 text-xs font-medium text-ink-soft">Try one</p>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              onClick={() => onState({ ...state, url: preset.url })}
              title={preset.note}
              className="rounded border border-line-strong px-2 py-1 text-[11px] text-ink-soft transition hover:border-brand-ink hover:text-brand-ink"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded border border-line bg-surface-sunken p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-ink-faint">Hooper will treat this as</span>
          <Badge tone={derivation.error ? "bad" : "info"}>{derivation.resolved}</Badge>
          <span className="text-xs text-ink-soft">{derivation.reason}</span>
        </div>
        {derivation.error ? (
          <p className="mt-2 font-mono text-[11px] text-bad">
            400 {derivation.error.code ?? "invalid_request"} · {derivation.error.message} (param:{" "}
            {derivation.error.param})
          </p>
        ) : null}
      </div>
    </div>
  );
}
