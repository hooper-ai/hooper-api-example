/**
 * Verify a `Hooper-Signature` header.
 *
 * This is the file to copy into your own backend. The scheme is a timestamped
 * HMAC over the raw body, which is what lets a receiver prove both that the
 * event came from Hooper and that it is not a replay of an old one:
 *
 *     Hooper-Signature: t=<unix>,v1=<hex hmac_sha256(secret, "{t}.{raw_body}")>
 *
 * The one rule that matters: `body` must be the EXACT bytes Hooper sent. Parse
 * the JSON only after verifying. In a Next.js route handler that means
 * `await req.text()` — `await req.json()` re-serializes and the digest will
 * never match.
 */

export const SIGNATURE_HEADER = "Hooper-Signature";
export const SIGNATURE_TOLERANCE_SECONDS = 300;

export type VerifyResult =
  | { ok: true; timestamp: number }
  | { ok: false; reason: "missing" | "malformed" | "mismatch" | "stale" | "no_secret"; timestamp?: number };

function parseHeader(header: string): { t?: number; v1: string[] } {
  const v1: string[] = [];
  let t: number | undefined;
  for (const item of header.split(",")) {
    const idx = item.indexOf("=");
    if (idx === -1) continue;
    const key = item.slice(0, idx).trim();
    const value = item.slice(idx + 1).trim();
    if (key === "t" && t === undefined) {
      const parsed = Number.parseInt(value, 10);
      if (Number.isFinite(parsed)) t = parsed;
    } else if (key === "v1") {
      v1.push(value);
    }
  }
  return { t, v1 };
}

/** Length-independent comparison — no early return on the first differing char. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sign(
  secret: string,
  body: string,
  timestamp?: number,
): Promise<string> {
  const t = timestamp ?? Math.floor(Date.now() / 1000);
  return `t=${t},v1=${await hmacSha256Hex(secret, `${t}.${body}`)}`;
}

export async function verify(
  secret: string,
  body: string,
  header: string | null | undefined,
  options: { toleranceSeconds?: number; now?: number } = {},
): Promise<VerifyResult> {
  if (!header) return { ok: false, reason: "missing" };
  const { t, v1 } = parseHeader(header);
  if (t === undefined || v1.length === 0) return { ok: false, reason: "malformed" };

  const expected = await hmacSha256Hex(secret, `${t}.${body}`);
  if (!v1.some((candidate) => constantTimeEqual(expected, candidate))) {
    return { ok: false, reason: "mismatch", timestamp: t };
  }

  // Signature is genuine; the clock check is what stops a replay of an old,
  // still-correctly-signed payload.
  const tolerance = options.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > tolerance) return { ok: false, reason: "stale", timestamp: t };

  return { ok: true, timestamp: t };
}
