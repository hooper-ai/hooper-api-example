/**
 * How Hooper reads a `source`, so the UI can preview the routing decision
 * and the refusals before you submit. The API is the authority:
 * https://developer.hooper.gg/sessions#sources
 */
import type { SingleSourceInput, SourceInput } from "./types";

/** Hosts Hooper routes to its Veo resolver, whatever `type` says. */
export const VEO_HOSTS = new Set(["app.veo.co", "c.veocdn.com"]);

/** A `parts` source holds 2 to 10 videos. */
export const MIN_PARTS = 2;
export const MAX_PARTS = 10;

export function isVeoHost(value: string): boolean {
  if (!value) return false;
  try {
    return VEO_HOSTS.has(new URL(value.trim()).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Links that always open a web page instead of the video file. Hooper refuses
 * any link whose answer is a web page with `400 source_not_video` (it checks
 * the answer, not the host); these are flagged before the request goes out.
 * Drive and Dropbox share links can go either way, so they're left to Hooper.
 */
const WEB_PAGE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "vimeo.com",
  "www.vimeo.com",
]);

export function looksLikeWebPage(value: string): boolean {
  try {
    const url = new URL(value.trim());
    const host = url.hostname.toLowerCase();
    return WEB_PAGE_HOSTS.has(host) || (host === "drive.google.com" && url.pathname.startsWith("/file/"));
  } catch {
    return false;
  }
}

export type Derivation = {
  /** What Hooper will actually route this as. */
  resolved: "upload" | "url" | "veo";
  /** Why — rendered next to the source picker. */
  reason: string;
  /** Set when the API will refuse the combination outright. */
  error?: { message: string; param: string; code?: string };
};

export function deriveSource(input: {
  declared?: "upload" | "url" | "veo" | "";
  uploadId?: string;
  url?: string;
  /** Prefix for `param`: `source`, or `source.parts.1` for a part. */
  at?: string;
}): Derivation {
  const at = input.at ?? "source";
  const declared = input.declared || undefined;
  const url = (input.url || "").trim();

  // No type: an upload_id means upload, anything else is a link.
  const effective = declared ?? (input.uploadId ? "upload" : "url");

  if (effective === "upload") {
    if (!input.uploadId) {
      return {
        resolved: "upload",
        reason: "type=upload requires an upload_id",
        error: { message: `${at}.upload_id is required for type=upload`, param: `${at}.upload_id` },
      };
    }
    return { resolved: "upload", reason: "upload_id → the file you sent to upload_url" };
  }

  if (!url) {
    return {
      resolved: effective,
      reason: `type=${effective} requires a url`,
      error: { message: `${at}.url is required for type=${effective}`, param: `${at}.url` },
    };
  }

  if (effective === "veo") {
    if (!isVeoHost(url)) {
      return {
        resolved: "veo",
        reason: "declared veo, but the host is not a Veo host",
        error: { message: `${at}.url is not a Veo link`, param: `${at}.type` },
      };
    }
    return { resolved: "veo", reason: "declared veo, host matches → fetched from Veo" };
  }

  // type == "url": a Veo link is STILL routed to Veo. Host detection wins in
  // this direction — only the reverse (declaring veo on a non-Veo host) errors.
  if (isVeoHost(url)) {
    return { resolved: "veo", reason: "a Veo host → fetched from Veo, whatever type says" };
  }
  if (looksLikeWebPage(url)) {
    return {
      resolved: "url",
      reason: "a share page, not the video file",
      error: {
        message: `${at}.url opens a web page, not a video file. Send a direct link to the MP4 or MOV, or upload it`,
        param: `${at}.url`,
        code: "source_not_video",
      },
    };
  }
  return { resolved: "url", reason: "public https link → Hooper downloads it (at least 1 MB/s)" };
}

/** Build the exact single `source` object to post. */
export function buildSource(input: {
  declared?: "upload" | "url" | "veo" | "";
  uploadId?: string;
  url?: string;
}): SingleSourceInput {
  if (input.declared === "upload" || (!input.declared && input.uploadId)) {
    return { type: "upload", upload_id: input.uploadId ?? "" };
  }
  if (input.declared === "veo") return { type: "veo", url: input.url ?? "" };
  if (input.declared === "url") return { type: "url", url: input.url ?? "" };
  return { url: input.url ?? "" }; // type omitted — Hooper derives it
}

function partKey(part: SingleSourceInput): string {
  return "upload_id" in part ? `upload:${part.upload_id}` : `url:${part.url.trim()}`;
}

/**
 * The refusals only `parts` can get, in the order the API checks them:
 * the count, then each part as a single source, then repeats.
 */
export function checkParts(parts: SingleSourceInput[]): { message: string; param: string; code: string } | null {
  if (parts.length < MIN_PARTS || parts.length > MAX_PARTS) {
    return {
      message: `source.parts takes ${MIN_PARTS} to ${MAX_PARTS} videos; for one video send a plain source`,
      param: "source.parts",
      code: "parameter_invalid",
    };
  }
  for (const [index, part] of parts.entries()) {
    const derived = deriveSource({
      declared: part.type ?? "",
      uploadId: "upload_id" in part ? part.upload_id : undefined,
      url: "url" in part ? part.url : undefined,
      at: `source.parts.${index}`,
    });
    if (derived.error) {
      return { ...derived.error, code: derived.error.code ?? "invalid_request" };
    }
  }
  const seen = new Set<string>();
  for (const [index, part] of parts.entries()) {
    const key = partKey(part);
    if (seen.has(key)) {
      return {
        message: `source.parts.${index} repeats an earlier part`,
        param: `source.parts.${index}`,
        code: "invalid_request",
      };
    }
    seen.add(key);
  }
  return null;
}

export function isPartsSource(source: SourceInput): source is { type?: "parts"; parts: SingleSourceInput[] } {
  return "parts" in source;
}
