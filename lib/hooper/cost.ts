/**
 * What a submit will hold, and what a session costs, in integer cents.
 *
 * The API is the authority; this reproduces its documented arithmetic
 * (https://developer.hooper.gg/billing) so the UI can show what a submit
 * reserves before you make it. No float ever touches a cent amount.
 *
 * You never send a video's length. The hold is an estimate; before
 * processing anything Hooper measures the video and resizes the hold to its
 * real cost, and a finished session is charged for that measured length.
 */
import type { Fps, Pricing, RateTier } from "./types";

export const SECONDS_PER_HOUR = 3600;
/** URL and Veo sources hold 2 hours: their size isn't Hooper's to trust. */
export const DEFAULT_HOLD_SECONDS = 2 * 3600;
/** An upload whose length can't be read is estimated from its size at 4 Mbps. */
export const ASSUMED_BITS_PER_SECOND = 4_000_000;
/** A stated length never lowers a hold below the file's size at this bitrate. */
export const MAX_PLAUSIBLE_BITS_PER_SECOND = 50_000_000;
/** A branding cover is prepended to the video for this long, and billed with it. */
export const COVER_SECONDS = 5;

/** The price-table multiples when `/v1/pricing` hasn't been read. */
export const DEFAULT_MULTIPLIERS: Record<TierKey, number> = {
  "1080p_30": 1,
  "1080p_60": 1.25,
  "2k_30": 1.5,
  "2k_60": 1.5,
};

export type TierKey = `${RateTier["resolution"]}_${Fps}`;

/** ceil(seconds × rate / 3600). Never charges 0 for a non-zero duration. */
export function costCentsFor(seconds: number, rateCentsPerHour: number): number {
  const s = Math.max(0, Math.trunc(seconds));
  if (s === 0) return 0;
  return Math.ceil((s * rateCentsPerHour) / SECONDS_PER_HOUR);
}

/** Bytes → seconds at the assumed 4 Mbps. 0 when the size is unknown. */
export function estimateSecondsFromBytes(sizeBytes: number | null | undefined): number {
  if (!sizeBytes || sizeBytes <= 0) return 0;
  return Math.ceil((sizeBytes * 8) / ASSUMED_BITS_PER_SECOND);
}

/**
 * The hold for one uploaded video. Hooper reads the length the file states
 * in its header; that can only lower the 4 Mbps size estimate, and never
 * below the file's size at 50 Mbps (the header is written by the uploader).
 * Pass the length your player reports (a `<video>` element's `duration`)
 * to preview it; without one, the size estimate applies.
 */
export function uploadHoldSeconds(sizeBytes: number, statedSeconds?: number | null): number {
  const estimate = estimateSecondsFromBytes(sizeBytes);
  if (statedSeconds === null || statedSeconds === undefined || !Number.isFinite(statedSeconds) || estimate <= 0) {
    return estimate;
  }
  const floor = Math.ceil((sizeBytes * 8) / MAX_PLAUSIBLE_BITS_PER_SECOND);
  return Math.min(estimate, Math.max(Math.ceil(statedSeconds), floor));
}

export type HoldSource =
  | { kind: "upload"; sizeBytes: number | null; statedSeconds?: number | null }
  | { kind: "link" };

/**
 * The seconds a submit estimates, before the cap: each upload at its own
 * estimate, plus the 2-hour default once if any video is a URL or Veo link.
 * The same rule covers a single source and every `parts` session.
 */
export function estimatedSecondsFor(sources: HoldSource[]): {
  seconds: number;
  basis: "upload" | "default" | "mixed";
} {
  let seconds = 0;
  let uploads = 0;
  let links = 0;
  for (const source of sources) {
    if (source.kind === "link") {
      links += 1;
    } else if (source.sizeBytes) {
      uploads += 1;
      seconds += uploadHoldSeconds(source.sizeBytes, source.statedSeconds);
    }
  }
  if (links > 0) seconds += DEFAULT_HOLD_SECONDS;
  if (seconds === 0) return { seconds: DEFAULT_HOLD_SECONDS, basis: "default" };
  return { seconds, basis: links && uploads ? "mixed" : links ? "default" : "upload" };
}

/** Python's round(): halves go to the even neighbour, as the API rounds a rate. */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (Math.abs(diff - 0.5) > 1e-9) return Math.round(value);
  return floor % 2 === 0 ? floor : floor + 1;
}

/** The multiples by tier, read from `/v1/pricing` `rates` when you have it. */
export function multipliersFrom(pricing: Pick<Pricing, "rates"> | null | undefined): Record<TierKey, number> {
  const multipliers = { ...DEFAULT_MULTIPLIERS };
  for (const tier of pricing?.rates ?? []) {
    multipliers[`${tier.resolution}_${tier.fps}` as TierKey] = tier.multiplier;
  }
  return multipliers;
}

/**
 * A session's per-hour rate: your 1080p30 rate for its model, times its
 * tier's multiple, plus the flat `region` fee (added, not multiplied).
 * At submit the source's resolution isn't known, so the hold uses the
 * 1080p tier; a source above 1080p is re-priced before processing.
 */
export function rateFor(args: {
  baseCentsPerHour: number;
  fps?: Fps;
  above1080p?: boolean;
  regionFeeCentsPerHour?: number;
  multipliers?: Record<TierKey, number>;
}): number {
  const tier: TierKey = `${args.above1080p ? "2k" : "1080p"}_${args.fps === 60 ? 60 : 30}`;
  const multiplier = (args.multipliers ?? DEFAULT_MULTIPLIERS)[tier];
  return roundHalfEven(args.baseCentsPerHour * multiplier) + (args.regionFeeCentsPerHour ?? 0);
}

/** The part of a cost that is the `region` fee, so the two parts add up to it. */
export function regionFeeCents(seconds: number, rateCentsPerHour: number, feeCentsPerHour: number): number {
  if (feeCentsPerHour <= 0) return 0;
  return Math.max(0, costCentsFor(seconds, rateCentsPerHour) - costCentsFor(seconds, rateCentsPerHour - feeCentsPerHour));
}

export type HoldQuote =
  | {
      ok: true;
      /** What the hold reserves, after the cap. */
      seconds: number;
      cents: number;
      /** True when the balance, not the estimate, set the hold. */
      capped: boolean;
    }
  | {
      /** The 402: the balance can't cover a single second. */
      ok: false;
      neededCents: number;
      availableCents: number;
    };

/**
 * The hold: the estimate, capped at the most seconds whose rounded-up cost
 * still fits the available balance. Refused only when that is zero seconds.
 */
export function quoteHold(args: {
  estimatedSeconds: number;
  rateCentsPerHour: number;
  availableCents: number;
}): HoldQuote {
  const estimated = Math.max(0, Math.trunc(args.estimatedSeconds));
  const rate = args.rateCentsPerHour;
  const affordable =
    rate > 0 ? Math.floor((Math.max(0, args.availableCents) * SECONDS_PER_HOUR) / rate) : estimated;
  const seconds = Math.min(estimated, affordable);
  if (seconds <= 0) {
    return {
      ok: false,
      neededCents: costCentsFor(estimated, rate),
      availableCents: args.availableCents,
    };
  }
  return { ok: true, seconds, cents: costCentsFor(seconds, rate), capped: seconds < estimated };
}

/**
 * What the measure step reserves once the source is probed:
 * `ceil(source + cover) + 1` seconds, the cover counting only when there is
 * one. Settle then charges the measured length of the processed video.
 */
export function measuredReserveSeconds(sourceSeconds: number, hasCover: boolean): number {
  return Math.ceil(Math.max(0, sourceSeconds) + (hasCover ? COVER_SECONDS : 0)) + 1;
}

export function formatCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "—";
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds && seconds !== 0) return "—";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return h > 0 ? `${h}h ${m}m ${s}s` : m > 0 ? `${m}m ${s}s` : `${s}s`;
}

/** A game clock: 412.5 → "6:52". */
export function formatClock(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
