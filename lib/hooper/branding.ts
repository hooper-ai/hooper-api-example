/**
 * The `branding` rules Hooper applies at submit, as documented in
 * https://developer.hooper.gg/sessions#branding
 *
 * Only what can be known without a network call is checked here. Hooper
 * also resolves the host (a private address is refused) and reads the
 * upload's first bytes; a URL image is downloaded when processing starts,
 * and a bad one fails the session with nothing charged.
 */
import type { Refusal } from "./rosters";
import type { BrandingInput } from "./types";

export const BRANDING_KINDS = ["cover", "logo"] as const;
export type BrandingKind = (typeof BRANDING_KINDS)[number];

export const MAX_BRANDING_URL_LENGTH = 2048;

/** What each image is for, and the shape to send. */
export const BRANDING_GUIDE: Record<BrandingKind, { where: string; image: string }> = {
  cover: {
    where: "Full-frame for the first 5 seconds of the processed video.",
    image: "16:9, ideally 1920×1080. Other shapes are scaled to fill and center-cropped.",
  },
  logo: {
    where:
      "Lower-right corner of the game footage and of every highlight, horizontal and vertical. Sized to cover the wordmark Veo and XbotGo cameras burn in.",
    image:
      "A transparent PNG, landscape between about 2.2:1 and 3.1:1 (e.g. 520×220). Give it a solid background if it must hide a camera watermark.",
  },
};

/**
 * A host that is private on its face. Hooper resolves every host and
 * refuses any private address; without DNS, only literals can be judged.
 */
function isPrivateLiteral(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1") return true;
  const octets = host.split(".").map(Number);
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return false;
  const [a, b] = octets;
  return (
    a === 10 || a === 127 || a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/** Why Hooper would refuse this URL, as far as it can be told offline, or null. */
export function urlProblem(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return "malformed url";
  }
  if (!parsed.hostname || parsed.username || parsed.password) return "url must not carry credentials";
  if (parsed.protocol !== "https:") return "url must use https";
  if (isPrivateLiteral(parsed.hostname)) return "host resolves to a non-public address";
  return null;
}

/** The first refusal Hooper would give `branding` at submit, or null. */
export function checkBranding(branding: BrandingInput | undefined): Refusal | null {
  if (!branding) return null;
  for (const kind of BRANDING_KINDS) {
    const asset = branding[kind] as { url?: string; upload_id?: string } | undefined;
    if (!asset) continue;
    const hasUrl = asset.url !== undefined && asset.url !== null;
    const hasUpload = asset.upload_id !== undefined && asset.upload_id !== null;
    if (hasUrl === hasUpload) {
      return {
        status: 400,
        code: "invalid_request",
        message: `branding.${kind} takes exactly one of upload_id or url`,
        param: `branding.${kind}`,
      };
    }
    if (hasUrl) {
      const param = `branding.${kind}.url`;
      if (asset.url!.length > MAX_BRANDING_URL_LENGTH) {
        return {
          status: 400,
          code: "invalid_request",
          message: `${param} must be at most ${MAX_BRANDING_URL_LENGTH} characters`,
          param,
        };
      }
      const problem = urlProblem(asset.url!);
      if (problem) {
        return { status: 400, code: "invalid_request", message: `${param} rejected: ${problem}`, param };
      }
    } else if (!/^up_[0-9A-Za-z]+$/.test(asset.upload_id!)) {
      const param = `branding.${kind}.upload_id`;
      return { status: 400, code: "invalid_request", message: `${param} is malformed`, param };
    }
  }
  return null;
}

/**
 * The format Hooper reads from the file's first bytes. A wrong
 * extension or `Content-Type` doesn't matter; these bytes do.
 */
export function sniffImageType(head: Uint8Array): "png" | "jpg" | "webp" | null {
  const starts = (bytes: number[], offset = 0) => bytes.every((b, i) => head[offset + i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (starts([0xff, 0xd8, 0xff])) return "jpg";
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  return null;
}
