"use client";

import { useState } from "react";
import { callApi, type BrowserExchange } from "@/lib/browser-client";
import {
  BRANDING_GUIDE,
  BRANDING_KINDS,
  checkBranding,
  sniffImageType,
  type BrandingKind,
} from "@/lib/hooper/branding";
import type { BrandingInput, Upload } from "@/lib/hooper/types";
import {
  IMAGE_CONTENT_TYPES,
  MAX_IMAGE_BYTES,
  formatBytes,
  imageContentTypeFor,
  uploadSingleShot,
} from "@/lib/hooper/upload";
import { Badge, Button, Field, inputClass } from "@/components/ui";

type Mode = "none" | "url" | "upload";

type AssetState = { mode: Mode; url: string; uploadId: string | null };

export type BrandingState = Record<BrandingKind, AssetState>;

export const INITIAL_BRANDING: BrandingState = {
  cover: { mode: "none", url: "", uploadId: null },
  logo: { mode: "none", url: "", uploadId: null },
};

/** Public sample images, and the addresses the server refuses at submit. */
const URL_PRESETS: Record<BrandingKind, { label: string; url: string; note: string }[]> = {
  cover: [
    { label: "Sample JPEG", url: "https://www.gstatic.com/webp/gallery/1.jpg", note: "Scaled to fill 1920×1080 and center-cropped" },
    { label: "http (rejected)", url: "http://cdn.example.com/cover.jpg", note: "url must use https" },
  ],
  logo: [
    { label: "Sample PNG", url: "https://www.gstatic.com/webp/gallery3/1.png", note: "A PNG with a transparent background" },
    { label: "Private host (rejected)", url: "https://localhost/logo.png", note: "host resolves to a non-public address" },
  ],
};

/** The exact `branding` object to post, or undefined when no image is set. */
export function buildBranding(state: BrandingState): BrandingInput | undefined {
  const branding: BrandingInput = {};
  for (const kind of BRANDING_KINDS) {
    const asset = state[kind];
    if (asset.mode === "url") branding[kind] = { url: asset.url };
    if (asset.mode === "upload" && asset.uploadId) branding[kind] = { upload_id: asset.uploadId };
  }
  return Object.keys(branding).length ? branding : undefined;
}

/**
 * The cover and the logo. Each is a public URL Hooper downloads when the job
 * starts, or an image you upload once and reuse on every session.
 */
export function BrandingSource({
  state,
  onState,
  onExchange,
}: {
  state: BrandingState;
  onState: (next: BrandingState) => void;
  onExchange: (exchange: BrowserExchange) => void;
}) {
  const refusal = checkBranding(buildBranding(state));

  return (
    <div className="space-y-5">
      {BRANDING_KINDS.map((kind) => (
        <AssetEditor
          key={kind}
          kind={kind}
          asset={state[kind]}
          onAsset={(asset) => onState({ ...state, [kind]: asset })}
          onExchange={onExchange}
        />
      ))}

      {refusal ? (
        <p className="rounded bg-bad-soft p-2 font-mono text-[11px] text-bad">
          {refusal.status} {refusal.code} · {refusal.message} (param: {refusal.param})
        </p>
      ) : null}

      <p className="text-[11px] text-ink-faint">
        The cover is part of the video: <code className="font-mono">duration_seconds</code>, shot
        timestamps and the bill all include its 5 seconds. A branded video is always 1920×1080. If an
        image turns out to be unusable, the session fails with{" "}
        <code className="font-mono">error.param</code> naming it, and nothing is charged.
      </p>
    </div>
  );
}

function AssetEditor({
  kind,
  asset,
  onAsset,
  onExchange,
}: {
  kind: BrandingKind;
  asset: AssetState;
  onAsset: (next: AssetState) => void;
  onExchange: (exchange: BrowserExchange) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [sniffed, setSniffed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick(next: File | null) {
    setFile(next);
    setError(null);
    setSniffed(null);
    if (!next) return;
    // The server reads the format from these bytes, not the name or type.
    const head = new Uint8Array(await next.slice(0, 12).arrayBuffer());
    setSniffed(sniffImageType(head));
  }

  async function upload() {
    if (!file) return;
    const contentType = imageContentTypeFor(file);
    if (!contentType) {
      setError("Only PNG, JPEG and WebP images are accepted.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError(`Image is ${formatBytes(file.size)}; the limit is 5 MB.`);
      return;
    }
    setBusy(true);
    setError(null);
    const created = await callApi<Upload>("POST", "/uploads", {
      body: { filename: file.name, content_type: contentType, size: file.size },
    });
    onExchange(created.exchange);
    if (!created.ok || !created.data) {
      setError(created.error ? `${created.error.code}: ${created.error.message}` : "Upload failed");
      setBusy(false);
      return;
    }
    try {
      await uploadSingleShot(created.data.upload_url, file, contentType);
      onAsset({ ...asset, uploadId: created.data.id });
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : String(uploadError));
    } finally {
      setBusy(false);
    }
  }

  const guide = BRANDING_GUIDE[kind];

  return (
    <div className="rounded border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-mono text-xs text-ink">branding.{kind}</p>
          <p className="mt-0.5 text-[11px] text-ink-faint">{guide.where}</p>
        </div>
        <div className="flex gap-1">
          {(["none", "url", "upload"] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => onAsset({ ...asset, mode })}
              className={`rounded px-2 py-1 text-xs ${
                asset.mode === mode
                  ? "bg-brand-soft font-medium text-brand-ink"
                  : "text-ink-faint hover:text-ink"
              }`}
            >
              {mode === "none" ? "None" : mode === "url" ? "URL" : "Upload"}
            </button>
          ))}
        </div>
      </div>

      {asset.mode === "url" ? (
        <div className="mt-3 space-y-2">
          <Field
            label={`branding.${kind}.url`}
            hint="Public https. Only the address is checked at submit; Hooper downloads the image when processing starts, before the video."
          >
            <input
              value={asset.url}
              onChange={(event) => onAsset({ ...asset, url: event.target.value })}
              placeholder={`https://cdn.customer.com/brand/${kind}.png`}
              className={inputClass}
            />
          </Field>
          <div className="flex flex-wrap gap-1.5">
            {URL_PRESETS[kind].map((preset) => (
              <button
                key={preset.label}
                onClick={() => onAsset({ ...asset, url: preset.url })}
                title={preset.note}
                className="rounded border border-line-strong px-2 py-1 text-[11px] text-ink-soft transition hover:border-brand-ink hover:text-brand-ink"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {asset.mode === "upload" ? (
        <div className="mt-3 space-y-2">
          <Field label="Image file" hint={`${Object.keys(IMAGE_CONTENT_TYPES).join(", ")}, up to 5 MB. ${guide.image}`}>
            <input
              type="file"
              accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
              onChange={(event) => void pick(event.target.files?.[0] ?? null)}
              className="w-full text-xs text-ink-soft file:mr-3 file:rounded file:border file:border-line-strong file:bg-surface file:px-2 file:py-1 file:text-xs file:text-ink"
            />
          </Field>
          {file ? (
            <p className="font-mono text-[11px] text-ink-faint">
              {file.name} · {formatBytes(file.size)} ·{" "}
              {sniffed ? (
                `reads as ${sniffed}`
              ) : (
                <span className="text-warn">not a PNG, JPEG or WebP by its bytes — submit gets 400 image_invalid</span>
              )}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => void upload()} disabled={!file || busy}>
              {busy ? "Uploading…" : "Upload image"}
            </Button>
            {asset.uploadId ? <Badge tone="ok">{asset.uploadId}</Badge> : null}
            {asset.uploadId ? (
              <span className="text-[11px] text-ink-faint">reusable — it isn&apos;t used up by a submit</span>
            ) : null}
          </div>
          {error ? <p className="rounded bg-bad-soft p-2 font-mono text-[11px] text-bad">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
