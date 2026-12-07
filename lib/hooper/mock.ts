/**
 * Fixture mode (`HOOPER_MOCK=1`).
 *
 * Lets the app run with no key, no network and no credit — which is how a
 * public deployment and the screenshots work. It also reaches states that
 * are slow or costly to reach for real: a finished job, the measure step, a
 * failed branding image, a `pro` box score, a 2K re-price.
 *
 * Shapes follow the API reference, and the refusals come from the same rules
 * the UI previews with (`checkRosters`, `checkBranding`, `checkParts`), so
 * what you see here is what a real response looks like. It is a simulation:
 * when the two disagree, https://developer.hooper.gg is right.
 *
 * Like a new account, the mock starts with the free trial and nothing else,
 * at the list price `GET /v1/pricing` publishes.
 *
 * Metadata switches, for paths you can't otherwise reach:
 *   demo_fail=1                     the job fails with no_hoops
 *   demo_fail=image_unavailable     a branding image URL doesn't answer
 *   demo_fail=source_too_slow       the video host is too slow
 *   demo_source_seconds=<n>         the video's measured length
 *   demo_resolution=2k              the source is above 1080p: re-priced at measure
 */
import { BRANDING_KINDS, checkBranding, sniffImageType, urlProblem } from "./branding";
import {
  costCentsFor,
  COVER_SECONDS,
  estimatedSecondsFor,
  estimateSecondsFromBytes,
  measuredReserveSeconds,
  multipliersFrom,
  quoteHold,
  rateFor,
  regionFeeCents,
  type HoldSource,
} from "./cost";
import { checkRosters, coerceJersey, METADATA_MAX_KEYS, teamNameFor } from "./rosters";
import { checkParts, deriveSource, isVeoHost, looksLikeWebPage } from "./source";
import {
  CAMERA_SETUPS,
  CORRECTION_TYPES,
  COURT_TYPES,
  GROUP_LEVELS,
  GROUP_PRIVACY,
  GROUP_TYPES,
  JERSEYS,
  RECORDING_SETUPS,
  SESSION_MODES,
  SESSION_TYPES,
  SIDES,
  TEAM_ID_OF,
  type ApiEvent,
  type Balance,
  type BoxScore,
  type CorrectionPlayer,
  type CreateSessionBody,
  type CreateShotCorrectionBody,
  type DeadTimeSegment,
  type Group,
  type Highlight,
  type Model,
  type Player,
  type Pricing,
  type RostersInput,
  type Session,
  type SessionSourcePart,
  type Shot,
  type ShotCorrection,
  type ShotState,
  type SingleSourceInput,
  type Upload,
  type UsageEvent,
  type WebhookEndpoint,
} from "./types";
import { IMAGE_CONTENT_TYPES, MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES, MAX_VIDEO_BYTES, maxVideoBytes } from "./upload";

/** The list price, trial and limits, as `GET /v1/pricing` publishes them. */
export const MOCK_PRICING: Pricing = (() => {
  const tiers = (base: number) =>
    ([
      ["1080p", 30, 1],
      ["1080p", 60, 1.25],
      ["2k", 30, 1.5],
      ["2k", 60, 1.5],
    ] as const).map(([resolution, fps, multiplier]) => {
      const cents = Math.round(base * multiplier);
      return {
        resolution,
        fps,
        multiplier,
        rate_cents_per_hour: cents,
        rate_usd_per_second: (cents / 360000).toFixed(6),
      };
    });
  const GiB = 1024 * 1024 * 1024;
  return {
    object: "pricing",
    currency: "usd",
    rate_cents_per_hour: 720,
    rate_usd_per_second: "0.002000",
    fps_60_rate_cents_per_hour: 900,
    fps_60_rate_usd_per_second: "0.002500",
    rates: tiers(720),
    pro_rate_cents_per_hour: 1080,
    pro_rate_usd_per_second: "0.003000",
    pro_rates: tiers(1080),
    regions: [{ region: "us", fee_cents_per_hour: 34, fee_usd_per_second: "0.000094" }],
    trial_credit_cents: 1500,
    trial_seconds_of_video: 7500,
    credit_expiry_months: 12,
    min_purchase_cents: 500,
    max_purchase_cents: 1_000_000,
    examples: [2400, 3600, 5400, 7200].map((seconds) => ({ seconds, cost_cents: costCentsFor(seconds, 720) })),
    limits: {
      max_video_bytes: 10 * GiB,
      fps_60_max_video_bytes: 20 * GiB,
      max_video_long_edge: 2560,
      max_video_short_edge: 1440,
      requests_per_minute: 60,
    },
    pricing_url: "https://www.hooper.gg/api/pricing",
    docs_url: "https://developer.hooper.gg/billing",
  };
})();

const MULTIPLIERS = multipliersFrom(MOCK_PRICING);
const REGION_FEE = MOCK_PRICING.regions[0].fee_cents_per_hour;
const baseRate = (model: Model) =>
  model === "pro" ? MOCK_PRICING.pro_rate_cents_per_hour : MOCK_PRICING.rate_cents_per_hour;

/** Seconds of wall clock a mock job spends in each state. */
const QUEUED_FOR = 6;
const PROCESSING_FOR = 14;
/** A URL or Veo video's length when demo_source_seconds isn't set: a 41-minute game. */
const DEFAULT_SOURCE_SECONDS = 2460;
const DEFAULT_GROUP_ID = "grp_482";
/** A future correction this far past our clock is refused. */
const MAX_FUTURE_SECONDS = 10 * 60;

type MockSession = Session & {
  _createdMs: number;
  _sourceSeconds: number;
  _measured: boolean;
  _model: Model;
  _rosters: RostersInput | null | undefined;
  _brandingUrls: string[];
  _uploadIds: string[];
  /** Every shot the run produced, set-aside ones included. */
  _shots: Shot[];
  _highlights: Highlight[];
  _players: Player[];
};

type MockUpload = {
  size: number;
  content_type: string;
  complete: boolean;
  /** Bytes stored so far, from byte 0: what a resume probe reports. */
  stored: number;
  /** The first bytes PUT, which is all Hooper reads to check an image. */
  head: Uint8Array | null;
};

type MockGroup = Group & { _ownedByOwner: boolean };

type MockState = {
  nextId: number;
  creditCents: number;
  sessions: MockSession[];
  usage: UsageEvent[];
  endpoints: WebhookEndpoint[];
  events: ApiEvent[];
  uploads: Map<string, MockUpload>;
  groups: MockGroup[];
  corrections: ShotCorrection[];
  idempotency: Map<string, { hash: string; response: MockResponse }>;
};

// Module scope survives between requests in one server process; a serverless
// function may start cold and forget it, which the README documents.
const globalRef = globalThis as unknown as { __hooperMock?: MockState };

function group(id: string, name: string, fields: Partial<MockGroup>): MockGroup {
  return {
    id,
    object: "group",
    created: Math.floor(Date.now() / 1000) - 86400 * 30,
    name,
    type: "team",
    privacy: "private",
    description: null,
    level: null,
    city: null,
    state: null,
    country: null,
    metadata: {},
    linked: true,
    default: false,
    _ownedByOwner: true,
    ...fields,
  };
}

function state(): MockState {
  if (!globalRef.__hooperMock) {
    globalRef.__hooperMock = {
      nextId: 18234,
      creditCents: MOCK_PRICING.trial_credit_cents,
      sessions: [],
      usage: [],
      endpoints: [],
      events: [],
      uploads: new Map(),
      groups: [
        group(DEFAULT_GROUP_ID, "Your organization", { default: true }),
        group("grp_390", "League All-Stars", { _ownedByOwner: false, level: "high-school" }),
        group("grp_377", "Acme JV", { linked: false, level: "high-school", city: "Austin", state: "TX" }),
      ],
      corrections: [],
      idempotency: new Map(),
    };
  }
  return globalRef.__hooperMock;
}

/** Wipes the fixture state. Tests only. */
export function resetMock(): void {
  globalRef.__hooperMock = undefined;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

// ---------------------------------------------------------------------------
// Results fixture
// ---------------------------------------------------------------------------

const box = (
  points: number,
  two: [number, number],
  three: [number, number],
  ast = 0,
  reb = 0,
  pro: Partial<BoxScore> = {},
): BoxScore => ({
  points,
  fg_2pt_att: two[1],
  fg_2pt_make: two[0],
  fg_3pt_att: three[1],
  fg_3pt_make: three[0],
  ft_att: 0,
  ft_make: 0,
  assist: ast,
  rebound: reb,
  oreb: 0,
  dreb: 0,
  block: 0,
  steal: 0,
  turnover: 0,
  ...pro,
});

const PRO_ONLY: (keyof BoxScore)[] = ["oreb", "dreb", "block", "steal", "turnover"];

/** The players the video "detected". Jersey and side come from the video. */
const DETECTED: { cluster: number; jersey: string | null; team_id: 1 | 2 | null; stats: BoxScore }[] = [
  { cluster: 1, jersey: "23", team_id: 1, stats: box(22, [5, 9], [4, 6], 3, 7, { oreb: 2, dreb: 5, block: 1, steal: 2, turnover: 1 }) },
  { cluster: 2, jersey: "7", team_id: 1, stats: box(14, [4, 8], [2, 5], 5, 2, { dreb: 2, steal: 3, turnover: 2 }) },
  { cluster: 3, jersey: "12", team_id: 1, stats: box(9, [3, 7], [1, 3], 1, 4, { oreb: 1, dreb: 3 }) },
  { cluster: 4, jersey: "34", team_id: 1, stats: box(6, [3, 6], [0, 0], 0, 6, { oreb: 3, dreb: 3, block: 2 }) },
  { cluster: 5, jersey: "23", team_id: 2, stats: box(17, [4, 10], [3, 7], 2, 5, { dreb: 4, steal: 1, turnover: 3 }) },
  { cluster: 6, jersey: "4", team_id: 2, stats: box(11, [4, 7], [1, 4], 4, 3, { oreb: 1, dreb: 2, block: 1 }) },
  { cluster: 7, jersey: null, team_id: null, stats: box(2, [1, 3], [0, 1], 0, 1) },
];

/**
 * The matching rule, simplified to the fixture: a player is named when its
 * number is on its own side's roster; a player on no side is looked up
 * across both and named only if the number is unique.
 */
function rosterEntryFor(detected: (typeof DETECTED)[number], rosters: RostersInput | null | undefined) {
  if (!rosters || detected.jersey === null) return undefined;
  const number = coerceJersey(detected.jersey);
  const sides = detected.team_id ? SIDES.filter((side) => TEAM_ID_OF[side] === detected.team_id) : SIDES;
  const hits = sides.flatMap((side) =>
    (rosters[side]?.players ?? []).filter((p) => coerceJersey(p.jersey) === number),
  );
  return hits.length === 1 ? hits[0] : undefined;
}

/** Where a shot puts numbers in the box score: who it credits, and with what. */
function contribution(shot: Shot): [string, Partial<BoxScore>][] {
  const out: [string, Partial<BoxScore>][] = [];
  const made = shot.made === true;
  const { scorer, assister, rebounder, blocker } = shot.players;
  if (scorer) {
    if (shot.is_free_throw) out.push([scorer, { ft_att: 1, ft_make: made ? 1 : 0, points: made ? 1 : 0 }]);
    else if (shot.is_three_point) out.push([scorer, { fg_3pt_att: 1, fg_3pt_make: made ? 1 : 0, points: made ? 3 : 0 }]);
    else out.push([scorer, { fg_2pt_att: 1, fg_2pt_make: made ? 1 : 0, points: made ? 2 : 0 }]);
  }
  if (assister && made) out.push([assister, { assist: 1 }]);
  if (rebounder && !made) out.push([rebounder, { rebound: 1 }]);
  if (blocker) out.push([blocker, { block: 1 }]);
  return out;
}

function addStats(players: Player[], shot: Shot, sign: 1 | -1): void {
  for (const [playerId, delta] of contribution(shot)) {
    const player = players.find((p) => p.id === playerId);
    if (!player) continue;
    for (const [key, value] of Object.entries(delta) as [keyof BoxScore, number][]) {
      player.stats[key] = Math.max(0, player.stats[key] + sign * value);
    }
  }
}

function pointsOf(shot: Pick<Shot, "made" | "is_free_throw" | "is_three_point">): number {
  if (!shot.made) return 0;
  return shot.is_free_throw ? 1 : shot.is_three_point ? 3 : 2;
}

function buildResults(session: MockSession): void {
  const pro = session._model === "pro";
  const teamNames: Record<1 | 2, string | null> = {
    1: session.teams.recording.name,
    2: session.teams.opponent.name,
  };
  const players: Player[] = DETECTED.map((detected): Player => {
    const entry = rosterEntryFor(detected, session._rosters);
    const stats = { ...detected.stats };
    if (!pro) for (const key of PRO_ONLY) stats[key] = 0;
    return {
      id: `plr_${detected.cluster}`,
      object: "player",
      name: entry?.name ?? null,
      jersey: detected.jersey,
      user_id: null,
      team_id: detected.team_id,
      team_name: detected.team_id ? teamNames[detected.team_id] : null,
      metadata: { ...(entry?.metadata ?? {}) },
      stats,
    };
  }).sort((a, b) => b.stats.points - a.stats.points);

  const base = `https://media.example.com/mock/${session.id}`;
  const cover = session.branding.cover ? COVER_SECONDS : 0;
  const deadTime: DeadTimeSegment[] = pro
    ? [
        { state: "warmup", start_seconds: cover, end_seconds: cover + 300 },
        { state: "halftime", start_seconds: cover + 1200, end_seconds: cover + 1500 },
      ]
    : [];
  const fixture = [
    { idx: 7, at: 412, made: true, three: true, scorer: "plr_1", assister: "plr_2", rebounder: null, blocker: null },
    { idx: 12, at: 655, made: true, three: false, scorer: "plr_5", assister: null, rebounder: null, blocker: null },
    { idx: 19, at: 1021, made: false, three: true, scorer: "plr_6", assister: null, rebounder: "plr_4", blocker: pro ? "plr_1" : null },
    // Shot during warmups: a `pro` session sets it aside with the dead time.
    ...(pro ? [{ idx: 2, at: 140, made: true, three: false, scorer: "plr_3", assister: null, rebounder: null, blocker: null }] : []),
  ];
  const shots: Shot[] = fixture.map((s): Shot => {
    const start = s.at + cover;
    const inDeadTime = deadTime.some((d) => start >= d.start_seconds && start < d.end_seconds);
    const checked = pro || s.made;
    return {
      id: `shot_${s.idx}`,
      object: "shot",
      index: s.idx,
      start_seconds: start,
      end_seconds: start + 8.5,
      rim_seconds: start + 4.8,
      made: s.made,
      points: pointsOf({ made: s.made, is_free_throw: false, is_three_point: s.three }),
      type: "fieldgoal",
      is_three_point: s.three,
      is_free_throw: false,
      is_fouled: false,
      location: { shot_image_normed: [0.42, 0.61], shot_world_normed: null, hoop_image_normed: null },
      excitement_score: s.made ? 0.87 : 0.31,
      // With flash a miss isn't checked; `low` is the call worth a reviewer's look.
      confidence: checked
        ? { made: s.idx === 12 ? "low" : "high", jersey: "medium", team: "high" }
        : { made: null, jersey: null, team: null },
      players: { scorer: s.scorer, assister: s.assister, rebounder: s.rebounder, blocker: s.blocker },
      highlight: s.made ? `hl_${s.idx}` : null,
      deleted: inDeadTime,
    };
  });
  const highlights: Highlight[] = shots
    .filter((shot) => shot.highlight)
    .map((shot): Highlight => ({
      id: shot.highlight!,
      object: "highlight",
      shot: shot.id,
      shot_index: shot.index,
      length_seconds: 8.5,
      is_lowlight: false,
      is_manual: false,
      player: shot.players.scorer,
      video: {
        default: `${base}/${shot.highlight}.mp4`,
        horizontal: `${base}/${shot.highlight}-h.mp4`,
        "1080p": `${base}/${shot.highlight}-1080.mp4`,
        "720p": `${base}/${shot.highlight}-720.mp4`,
        "480p": null,
        "360p": `${base}/${shot.highlight}-360.mp4`,
        "240p": null,
        "144p": null,
      },
      preview: { default: `${base}/${shot.highlight}.jpg`, horizontal: null },
      created: nowSeconds(),
    }));

  session._players = players;
  session._shots = shots;
  session._highlights = highlights;
  session.dead_time = deadTime;
  session.model = session._model;
  session.video = {
    url: `${base}/video.mp4`,
    preview_url: `${base}/preview.jpg`,
    "1080p": `${base}/video-1080.mp4`,
    "720p": `${base}/video-720.mp4`,
    "360p": `${base}/video-360.mp4`,
    width: 1920,
    height: 1080,
    fps: 30,
  };
  session.artifacts = {
    actions: `${base}/actions.jsonl`,
    balls: `${base}/balls.jsonl`,
    hoops: `${base}/hoops.jsonl`,
    clusters: `${base}/clusters.jsonl`,
  };
  refreshLists(session);
}

/** Rebuilds the embedded lists and totals from the run's shots, as a read would see them. */
function refreshLists(session: MockSession): void {
  const counted = session._shots.filter((shot) => !shot.deleted);
  const countedShotIds = new Set(counted.map((shot) => shot.id));
  session.players = list(session._players, `/v1/sessions/${session.id}/players`);
  session.shots = list(counted, `/v1/sessions/${session.id}/shots`);
  session.highlights = list(
    session._highlights.filter((h) => h.shot && countedShotIds.has(h.shot)),
    `/v1/sessions/${session.id}/highlights`,
  );
  session.totals = session._players.reduce<BoxScore>((sum, p) => {
    for (const key of Object.keys(sum) as (keyof BoxScore)[]) sum[key] += p.stats[key];
    return sum;
  }, box(0, [0, 0], [0, 0]));
}

const ERROR_MESSAGES: Record<string, string> = {
  no_hoops: "No hoop was detected in the video",
  source_too_slow:
    "The video host sent data too slowly (under 1 MB/s); upload the file with /v1/uploads instead. Nothing was charged",
  insufficient_credits:
    "Not enough credits for this video's measured length; nothing was charged. Add credits and resubmit",
};

function list<T>(items: T[], url: string) {
  return { object: "list" as const, data: items.slice(0, 100), has_more: items.length > 100, total_count: items.length, url };
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

function usageFor(session: MockSession): UsageEvent | undefined {
  return state().usage.find((u) => u.session === session.id);
}

function fail(session: MockSession, code: string, param?: string): void {
  session.status = "failed";
  session.error = param
    ? {
        code,
        param,
        message: `The ${param.split(".")[1]} image could not be downloaded. Its url must be public https and return the image (status 200) within 15 seconds, with at most 3 redirects. Fix it and resubmit; nothing was charged.`,
      }
    : { code, message: ERROR_MESSAGES[code] ?? "Processing failed", param: null };
  session.cost_cents = 0;
  session.region_fee_cents = 0;
  const usage = usageFor(session);
  if (usage) {
    usage.status = "voided";
    usage.voided_at = nowSeconds();
    // As on the API: a void zeroes the cost and leaves quantity_seconds at
    // what was held, which was never charged.
    usage.cost_cents = 0;
    usage.region_fee_cents = 0;
  }
  emitEvent(session);
}

/**
 * The measure step: before any processing, the hold becomes the real cost
 * of the probed length (re-priced at 2K for a source above 1080p), or the
 * session fails with nothing charged. URL branding images download first.
 */
function measure(session: MockSession): boolean {
  session._measured = true;
  const failWith = session.metadata.demo_fail;
  if (failWith === "image_unavailable" && session._brandingUrls.length) {
    fail(session, "image_unavailable", `branding.${session._brandingUrls[0]}`);
    return false;
  }
  if (failWith === "source_too_slow" && session.source.type !== "upload") {
    fail(session, "source_too_slow");
    return false;
  }
  const usage = usageFor(session);
  if (!usage) return true;
  if (session.metadata.demo_resolution === "2k") {
    usage.rate_cents_per_hour =
      rateFor({ baseCentsPerHour: baseRate(session._model), fps: session.fps, above1080p: true, multipliers: MULTIPLIERS }) +
      usage.region_fee_cents_per_hour;
  }
  const reserve = measuredReserveSeconds(session._sourceSeconds, session.branding.cover);
  const cost = costCentsFor(reserve, usage.rate_cents_per_hour);
  // Live credit minus every *other* open hold.
  const otherHolds = state()
    .usage.filter((u) => u.status === "held" && u.id !== usage.id)
    .reduce((total, u) => total + u.cost_cents, 0);
  if (cost > state().creditCents - otherHolds) {
    fail(session, "insufficient_credits");
    return false;
  }
  usage.held_seconds = reserve;
  usage.quantity_seconds = reserve;
  usage.cost_cents = cost;
  session.cost_cents = cost;
  return true;
}

/** Status is a function of elapsed time, so a mock session really does move. */
function advance(session: MockSession): MockSession {
  // Terminal states are final — a settled hold is never re-settled.
  if (session.status === "processed" || session.status === "failed") return session;
  const elapsed = (Date.now() - session._createdMs) / 1000;

  if (elapsed < QUEUED_FOR) {
    session.status = "queued";
    return session;
  }
  if (!session._measured && !measure(session)) return session;
  if (elapsed < QUEUED_FOR + PROCESSING_FOR) {
    session.status = "processing";
    return session;
  }

  // Terminal: settle or void the hold, then emit the event.
  if (session.metadata.demo_fail === "1") {
    fail(session, "no_hoops");
    return session;
  }
  const measured = session._sourceSeconds + (session.branding.cover ? COVER_SECONDS : 0);
  const usage = usageFor(session);
  const rate = usage?.rate_cents_per_hour ?? baseRate(session._model);
  const fee = usage?.region_fee_cents_per_hour ?? 0;
  session.status = "processed";
  session.run_version = 1;
  session.duration_seconds = measured;
  session.cost_cents = costCentsFor(measured, rate);
  session.region_fee_cents = regionFeeCents(measured, rate, fee);
  buildResults(session);
  if (usage) {
    usage.status = "settled";
    usage.settled_at = nowSeconds();
    usage.quantity_seconds = measured;
    usage.cost_cents = session.cost_cents;
    usage.region_fee_cents = session.region_fee_cents;
    state().creditCents -= session.cost_cents;
  }
  emitEvent(session);
  return session;
}

function emitEvent(session: MockSession): void {
  const s = state();
  const type = session.status === "failed" ? "session.failed" : "session.processed";
  if (s.events.some((e) => e.data.object.id === session.id && e.type === type)) return;
  s.events.unshift({
    id: `evt_${s.nextId++}`,
    object: "event",
    type,
    created: nowSeconds(),
    data: { object: publicSession(session) },
  });
}

function publicSession(session: MockSession): Session {
  const {
    _createdMs,
    _sourceSeconds,
    _measured,
    _model,
    _rosters,
    _brandingUrls,
    _uploadIds,
    _shots,
    _highlights,
    _players,
    ...rest
  } = session;
  return structuredClone(rest);
}

function heldCents(): number {
  return state()
    .usage.filter((u) => u.status === "held")
    .reduce((total, u) => total + u.cost_cents, 0);
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export type MockResponse = { status: number; body: unknown; headers?: Record<string, string> };

function errorResponse(
  status: number,
  type: string,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): MockResponse {
  return { status, body: { error: { type, code, message, ...extra } } };
}

const invalid = (message: string, param: string | null, code = "invalid_request", status = 400) =>
  errorResponse(status, "invalid_request_error", code, message, { param });

const missing = (what: string) =>
  errorResponse(404, "invalid_request_error", "resource_missing", `No such ${what}`, { param: "id" });

function oneOf(values: readonly unknown[]): string {
  return `Input should be ${values.map((v) => (typeof v === "string" ? `'${v}'` : String(v))).join(", ")}`;
}

function metadataProblem(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return "metadata must be an object of strings";
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > METADATA_MAX_KEYS) return `Value error, metadata may hold at most ${METADATA_MAX_KEYS} keys`;
  for (const [key, v] of entries) {
    if (key.length > 40 || String(v).length > 500) return "Value error, metadata keys ≤ 40 chars, values ≤ 500 chars";
  }
  return null;
}

/** The `parameter_invalid` checks the request model makes before anything else. */
function checkFields(input: CreateSessionBody): MockResponse | null {
  const raw = input as unknown as Record<string, unknown>;
  if ("match_original_video_spec" in raw) {
    return invalid('Value error, match_original_video_spec was replaced by bitrate: "original"', null, "parameter_invalid");
  }
  const options = (input.options ?? {}) as Record<string, unknown>;
  const allowed: Record<string, readonly unknown[]> = {
    session_type: SESSION_TYPES,
    session_mode: SESSION_MODES,
    camera_setup: CAMERA_SETUPS,
    jerseys: JERSEYS,
    court_type: COURT_TYPES,
    recording_setup: RECORDING_SETUPS,
    point_system: [1, 2, 3],
    model: ["beta", "flash", "pro"],
  };
  for (const [name, values] of Object.entries(allowed)) {
    const value = options[name];
    if (value !== undefined && value !== null && !values.includes(value)) {
      return invalid(oneOf(values), `options.${name}`, "parameter_invalid");
    }
  }
  const numPlayers = options.num_players;
  if (numPlayers !== undefined && numPlayers !== null && !(Number.isInteger(numPlayers) && Number(numPlayers) >= 1 && Number(numPlayers) <= 10)) {
    return invalid("Input should be between 1 and 10", "options.num_players", "parameter_invalid");
  }
  if (options.jerseys != null && "has_jerseys" in options) {
    return invalid("Value error, send jerseys or has_jerseys, not both", "options", "parameter_invalid");
  }
  if (raw.fps !== undefined && raw.fps !== 30 && raw.fps !== 60) return invalid(oneOf([30, 60]), "fps", "parameter_invalid");
  if (raw.bitrate !== undefined && raw.bitrate !== "standard" && raw.bitrate !== "original") {
    return invalid(oneOf(["standard", "original"]), "bitrate", "parameter_invalid");
  }
  if (raw.region !== undefined && raw.region !== null && raw.region !== "us") {
    return invalid(oneOf(["us"]), "region", "parameter_invalid");
  }
  const meta = metadataProblem(input.metadata);
  if (meta) return invalid(meta, "metadata", "parameter_invalid");
  return null;
}

/** A part's own fields: anything else is refused, so a later field can't change its meaning. */
function checkPartFields(parts: unknown[]): MockResponse | null {
  for (const [index, part] of parts.entries()) {
    if (typeof part !== "object" || part === null) {
      return invalid("Input should be a valid dictionary", `source.parts.${index}`, "parameter_invalid");
    }
    for (const key of Object.keys(part)) {
      if (!["type", "upload_id", "url"].includes(key)) {
        return invalid("Extra inputs are not permitted", `source.parts.${index}.${key}`, "parameter_invalid");
      }
    }
  }
  return null;
}

type ResolvedVideo = { part: SessionSourcePart; hold: HoldSource; seconds: number; sizeBytes: number | null };

/** One video (a single source or a part), resolved and refused as the API does. */
function resolveVideo(source: SingleSourceInput, at: string, fps: 30 | 60): ResolvedVideo | MockResponse {
  const s = state();
  const fields = source as { type?: string; upload_id?: string; url?: string };
  const derived = deriveSource({ declared: (fields.type ?? "") as "", uploadId: fields.upload_id, url: fields.url, at });
  if (derived.resolved === "upload") {
    if (derived.error) return invalid(derived.error.message, derived.error.param);
    const upload = s.uploads.get(fields.upload_id ?? "");
    if (!upload || !upload.complete || !upload.content_type.startsWith("video/")) {
      return invalid("upload has no video yet — PUT the file to upload_url first", `${at}.upload_id`, "upload_incomplete", 409);
    }
    if (upload.size > maxVideoBytes(fps)) {
      s.uploads.delete(fields.upload_id!);
      return invalid(
        `video is larger than the ${fps === 60 ? 20 : 10} GB limit; the upload was deleted`,
        `${at}.upload_id`,
        "video_too_large",
      );
    }
    return {
      part: { type: "upload", upload_id: fields.upload_id!, url: `api-uploads/${fields.upload_id}/video.mp4` },
      hold: { kind: "upload", sizeBytes: upload.size },
      seconds: estimateSecondsFromBytes(upload.size),
      sizeBytes: upload.size,
    };
  }
  if (derived.error) return invalid(derived.error.message, derived.error.param, derived.error.code ?? "invalid_request");
  const url = (fields.url ?? "").trim();
  if (!isVeoHost(url)) {
    const problem = urlProblem(url);
    if (problem) return invalid(`${at}.url rejected: ${problem}`, `${at}.url`);
    if (looksLikeWebPage(url)) {
      return invalid(`${at}.url opens a web page, not a video file`, `${at}.url`, "source_not_video");
    }
  }
  return {
    part: { type: derived.resolved as "url" | "veo", upload_id: null, url },
    hold: { kind: "link" },
    seconds: DEFAULT_SOURCE_SECONDS,
    sizeBytes: null,
  };
}

function createSession(input: CreateSessionBody): MockResponse {
  const s = state();
  const source = input?.source as Record<string, unknown> | undefined;
  if (!source) return invalid("Field required", "source", "parameter_invalid");

  // The request model's own checks come first (parameter_invalid)…
  const fields = checkFields(input);
  if (fields) return fields;
  const fps = (input.fps ?? 30) as 30 | 60;
  const model: Model = input.options?.model === "pro" ? "pro" : "flash";
  const isParts = "parts" in source || source.type === "parts";
  if (Array.isArray(source.parts)) {
    const partFields = checkPartFields(source.parts);
    if (partFields) return partFields;
    const count = checkParts(source.parts as SingleSourceInput[]);
    if (count?.code === "parameter_invalid") return invalid(count.message, count.param, count.code);
  }
  // …then the rules across fields, in the order the API applies them.
  if (isParts && fps === 60) {
    return invalid("fps 60 does not support source.parts; send one video", "fps", "parameter_invalid");
  }
  if (isParts && input.bitrate === "original") {
    return invalid("bitrate original does not support source.parts; send one video", "bitrate", "parameter_invalid");
  }

  // Group: one of your organization's linked groups, or its own.
  const groupId = input.group ?? DEFAULT_GROUP_ID;
  if (!s.groups.some((g) => g.id === groupId && g.linked)) {
    return invalid("group does not belong to this organization", "group");
  }

  const roster = checkRosters(input.rosters, input.options);
  if (roster) return invalid(roster.message, roster.param, roster.code, roster.status);

  // Source: a single video, or `parts`, each part refused as a source would be.
  let videos: ResolvedVideo[];
  if (isParts) {
    if (source.type !== undefined && source.type !== "parts") {
      return invalid(`source.parts can't be sent with type=${source.type}; use type=parts`, "source.type");
    }
    if (!Array.isArray(source.parts)) return invalid("source.parts is required for type=parts", "source.parts");
    if (source.upload_id !== undefined || source.url !== undefined) {
      return invalid("source.parts can't be sent with upload_id or url", "source.parts");
    }
    videos = [];
    for (const [index, part] of (source.parts as SingleSourceInput[]).entries()) {
      const resolved = resolveVideo(part, `source.parts.${index}`, 30);
      if ("status" in resolved) return resolved;
      videos.push(resolved);
    }
    const repeat = checkParts(source.parts as SingleSourceInput[]);
    if (repeat) return invalid(repeat.message, repeat.param, repeat.code);
    const uploadedBytes = videos.reduce((total, v) => total + (v.sizeBytes ?? 0), 0);
    if (uploadedBytes > MAX_VIDEO_BYTES) {
      return invalid("the uploaded parts total more than 10 GB; nothing was deleted", "source.parts", "video_too_large");
    }
  } else {
    const resolved = resolveVideo(source as SingleSourceInput, "source", fps);
    if ("status" in resolved) return resolved;
    videos = [resolved];
  }

  // Branding.
  const branding = checkBranding(input.branding);
  if (branding) return invalid(branding.message, branding.param, branding.code, branding.status);
  const brandingUrls: string[] = [];
  for (const kind of BRANDING_KINDS) {
    const asset = input.branding?.[kind] as { url?: string; upload_id?: string } | undefined;
    if (!asset) continue;
    if (asset.url) {
      brandingUrls.push(kind);
      continue;
    }
    const param = `branding.${kind}.upload_id`;
    const upload = s.uploads.get(asset.upload_id!);
    if (!upload || !upload.complete || !(upload.content_type in IMAGE_CONTENT_TYPES)) {
      return invalid(
        "upload has no image yet — create it with an image content_type and PUT the file to upload_url first",
        param,
        "upload_incomplete",
        409,
      );
    }
    if (!upload.head || !sniffImageType(upload.head)) {
      return invalid(`${param} is not a PNG, JPEG or WebP image`, param, "image_invalid");
    }
  }

  // The hold: the estimate at the 1080p rate for this fps and model, plus the
  // region fee, capped at the balance; 402 only when nothing is available.
  const regionFee = input.region === "us" ? REGION_FEE : 0;
  const rate = rateFor({ baseCentsPerHour: baseRate(model), fps, multipliers: MULTIPLIERS }) + regionFee;
  const estimated = estimatedSecondsFor(videos.map((v) => v.hold)).seconds;
  const available = s.creditCents - heldCents();
  const quote = quoteHold({ estimatedSeconds: estimated, rateCentsPerHour: rate, availableCents: available });
  if (!quote.ok) {
    const reserved = heldCents() > 0 && s.creditCents > 0;
    return errorResponse(
      402,
      "insufficient_credits",
      "insufficient_credits",
      reserved
        ? "All your credit is reserved for videos in progress; it frees up as they're measured and processed"
        : "Not enough credits to process this video",
      { needed_cents: quote.neededCents, available_cents: quote.availableCents, ...(reserved ? { held_cents: heldCents() } : {}) },
    );
  }

  const id = `sess_${s.nextId++}`;
  const metadata = input.metadata ?? {};
  const demoSeconds = Number(metadata.demo_source_seconds);
  const empty = (name: string) => list([], `/v1/sessions/${id}/${name}`);
  const single = videos.length === 1 && !isParts ? videos[0].part : null;
  const session: MockSession = {
    id,
    object: "session",
    created: nowSeconds(),
    status: "queued",
    group: groupId,
    source: single
      ? { type: single.type, upload_id: single.upload_id, url: single.url, parts: null }
      : { type: "parts", upload_id: null, url: null, parts: videos.map((v) => v.part) },
    metadata,
    branding: { cover: Boolean(input.branding?.cover), logo: Boolean(input.branding?.logo) },
    fps,
    bitrate: isParts ? "standard" : (input.bitrate ?? "original"),
    region: input.region ?? null,
    model: null,
    dead_time: [],
    teams: {
      recording: {
        name: teamNameFor("recording", input.rosters, input.options),
        metadata: { ...(input.rosters?.recording?.metadata ?? {}) },
      },
      opponent: {
        name: teamNameFor("opponent", input.rosters, input.options),
        metadata: { ...(input.rosters?.opponent?.metadata ?? {}) },
      },
    },
    run_version: null,
    duration_seconds: null,
    cost_cents: quote.cents,
    region_fee_cents: regionFeeCents(quote.seconds, rate, regionFee),
    highlights: empty("highlights"),
    shots: empty("shots"),
    players: empty("players"),
    totals: box(0, [0, 0], [0, 0]),
    video: { url: null, preview_url: null, "1080p": null, "720p": null, "360p": null, width: null, height: null, fps: null },
    artifacts: { actions: null, balls: null, hoops: null, clusters: null },
    error: null,
    _createdMs: Date.now(),
    _sourceSeconds: demoSeconds > 0 ? demoSeconds : videos.reduce((total, v) => total + v.seconds, 0),
    _measured: false,
    _model: model,
    _rosters: input.rosters,
    _brandingUrls: brandingUrls,
    _uploadIds: videos.flatMap((v) => (v.part.upload_id ? [v.part.upload_id] : [])),
    _shots: [],
    _highlights: [],
    _players: [],
  };
  s.sessions.unshift(session);
  s.usage.unshift({
    id: `ue_${s.nextId++}`,
    object: "usage_event",
    created: nowSeconds(),
    session: id,
    group: session.group,
    api_key: "key_1",
    sku: "video_processing",
    status: "held",
    run_version: 1,
    held_seconds: quote.seconds,
    quantity_seconds: quote.seconds,
    rate_cents_per_hour: rate,
    region_fee_cents_per_hour: regionFee,
    cost_cents: quote.cents,
    region_fee_cents: session.region_fee_cents ?? 0,
    settled_at: null,
    voided_at: null,
  });
  return {
    status: 201,
    body: publicSession(session),
    headers: {
      "x-hooper-cost-cents": String(quote.cents),
      "x-hooper-balance-cents": String(s.creditCents - heldCents()),
    },
  };
}

function deleteSession(session: MockSession): MockResponse {
  const s = state();
  if (session.status !== "processed" && session.status !== "failed") {
    return invalid(
      `session is ${session.status}; wait for processed or failed, then delete it`,
      "id",
      "session_not_deletable",
      409,
    );
  }
  if (!s.groups.some((g) => g.id === session.group && g.linked)) {
    return errorResponse(403, "invalid_request_error", "group_not_linked",
      "the session's group is no longer linked to your organization", { param: "id" });
  }
  s.sessions = s.sessions.filter((x) => x.id !== session.id);
  return { status: 200, body: { id: session.id, object: "session", deleted: true } };
}

// ---------------------------------------------------------------------------
// Shot corrections
// ---------------------------------------------------------------------------

function checkPlayerRef(session: MockSession, ref: unknown, param: string): MockResponse | null {
  if (ref === null) return null;
  if (typeof ref !== "object") return invalid("Input should be a valid dictionary", param, "parameter_invalid");
  const r = ref as Record<string, unknown>;
  for (const key of Object.keys(r)) {
    if (!["player", "team", "jersey"].includes(key)) {
      return invalid("Extra inputs are not permitted", `${param}.${key}`, "parameter_invalid");
    }
  }
  if (r.player !== undefined) {
    if (r.team !== undefined || r.jersey !== undefined) return invalid("Send either player, or team and jersey", param);
    if (!session._players.some((p) => p.id === r.player)) return invalid("No such player in this session", `${param}.player`);
    return null;
  }
  if (r.team === undefined || r.jersey === undefined) return invalid("Send either player, or team and jersey", param);
  if (r.team !== "recording" && r.team !== "opponent") return invalid(oneOf(SIDES), `${param}.team`, "parameter_invalid");
  if (typeof r.jersey !== "string" || !/^\d{1,3}$/.test(r.jersey)) {
    return invalid("String should match pattern '^\\d{1,3}$'", `${param}.jersey`, "parameter_invalid");
  }
  const wearing = session._players.filter(
    (p) => p.team_id === TEAM_ID_OF[r.team as "recording" | "opponent"] && p.jersey !== null && coerceJersey(p.jersey) === coerceJersey(r.jersey as string),
  );
  if (wearing.length > 1) return invalid("Two players on that side wear that jersey; send player instead", param);
  return null;
}

function checkShotState(session: MockSession, value: unknown, side: string): MockResponse | null {
  if (typeof value !== "object" || value === null) return invalid("Input should be a valid dictionary", side, "parameter_invalid");
  const state = value as Record<string, unknown>;
  for (const key of Object.keys(state)) {
    if (!["made", "is_three_point", "is_free_throw", "is_fouled", "players"].includes(key)) {
      return invalid("Extra inputs are not permitted", `${side}.${key}`, "parameter_invalid");
    }
  }
  for (const flag of ["made", "is_three_point", "is_free_throw", "is_fouled"]) {
    if (flag in state && state[flag] === null) {
      return invalid(`${flag} can't be null; leave it out to keep it unchanged`, `${side}.${flag}`);
    }
    if (flag in state && typeof state[flag] !== "boolean") {
      return invalid("Input should be a valid boolean", `${side}.${flag}`, "parameter_invalid");
    }
  }
  if (state.is_free_throw === true && state.is_three_point === true) {
    return invalid("A free throw can't be a three-pointer", side);
  }
  if ("players" in state) {
    if (state.players === null) return invalid("players can't be null; set a role to null for nobody", `${side}.players`);
    const players = state.players as Record<string, unknown>;
    for (const role of Object.keys(players).sort()) {
      if (!["scorer", "assister", "rebounder"].includes(role)) {
        return invalid("Extra inputs are not permitted", `${side}.players.${role}`, "parameter_invalid");
      }
      const problem = checkPlayerRef(session, players[role], `${side}.players.${role}`);
      if (problem) return problem;
    }
  }
  return null;
}

/** A `team` + `jersey` reference: the player wearing it, or a new player on that side. */
function resolvePlayer(session: MockSession, ref: CorrectionPlayer | null): string | null {
  if (ref === null) return null;
  if ("player" in ref) return ref.player;
  const teamId = TEAM_ID_OF[ref.team];
  const found = session._players.find(
    (p) => p.team_id === teamId && p.jersey !== null && coerceJersey(p.jersey) === coerceJersey(ref.jersey),
  );
  if (found) return found.id;
  const s = state();
  const added: Player = {
    id: `plr_${s.nextId++}`,
    object: "player",
    name: null,
    jersey: ref.jersey,
    user_id: null,
    team_id: teamId,
    team_name: session.teams[ref.team].name,
    metadata: {},
    stats: box(0, [0, 0], [0, 0]),
  };
  session._players.push(added);
  return added.id;
}

function applyCorrection(session: MockSession, shot: Shot, body: CreateShotCorrectionBody): void {
  if (!shot.deleted) addStats(session._players, shot, -1);
  if (body.type === "deleted") {
    shot.deleted = true;
  } else {
    shot.deleted = false;
    const change: ShotState = body.corrected ?? {};
    for (const flag of ["made", "is_three_point", "is_free_throw", "is_fouled"] as const) {
      if (change[flag] !== undefined) shot[flag] = change[flag]!;
    }
    for (const [role, ref] of Object.entries(change.players ?? {}) as ["scorer" | "assister" | "rebounder", CorrectionPlayer | null][]) {
      shot.players[role] = resolvePlayer(session, ref);
    }
    shot.points = pointsOf(shot);
    addStats(session._players, shot, 1);
  }
  refreshLists(session);
}

function createCorrection(session: MockSession, shotId: string, input: unknown): MockResponse {
  const shot = session._shots.find((x) => x.id === shotId);
  if (!shot) return missing("shot");
  if (typeof input !== "object" || input === null) return invalid("Input should be a valid dictionary", null, "parameter_invalid");
  const body = input as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!["type", "corrected", "original", "verified_at", "metadata"].includes(key)) {
      return invalid("Extra inputs are not permitted", key, "parameter_invalid");
    }
  }
  if (!CORRECTION_TYPES.includes(body.type as (typeof CORRECTION_TYPES)[number])) {
    return invalid(oneOf(CORRECTION_TYPES), "type", "parameter_invalid");
  }
  if (!Number.isInteger(body.verified_at) || Number(body.verified_at) <= 0) {
    return invalid("Input should be greater than 0", "verified_at", "parameter_invalid");
  }
  const meta = metadataProblem(body.metadata);
  if (meta) return invalid(meta, "metadata", "parameter_invalid");
  if (Number(body.verified_at) > nowSeconds() + MAX_FUTURE_SECONDS) {
    return invalid("verified_at is more than 10 minutes in the future; send unix seconds", "verified_at");
  }
  if (body.corrected !== undefined && body.type !== "corrected") {
    return invalid("corrected is only allowed when type is corrected", "corrected");
  }
  for (const side of ["corrected", "original"]) {
    if (body[side] !== undefined && body[side] !== null) {
      const problem = checkShotState(session, body[side], side);
      if (problem) return problem;
    }
  }
  const corrected = (body.corrected ?? {}) as ShotState;
  const changes =
    Object.keys(corrected).filter((k) => k !== "players").length + Object.keys(corrected.players ?? {}).length;
  if (body.type === "corrected" && changes === 0 && !Object.keys((body.metadata as object) ?? {}).length) {
    return invalid("A corrected shot needs at least one field in corrected, or metadata", "corrected");
  }

  const typed = body as unknown as CreateShotCorrectionBody;
  // The latest decision wins: an older one is recorded but doesn't overwrite a newer one.
  const newest = state()
    .corrections.filter((c) => c.session === session.id && c.shot === shotId)
    .reduce((max, c) => Math.max(max, c.verified_at), 0);
  if (typed.verified_at >= newest) applyCorrection(session, shot, typed);

  const correction: ShotCorrection = {
    id: `corr_${(state().nextId++).toString(16).padStart(16, "0")}`,
    object: "shot_correction",
    created: nowSeconds(),
    session: session.id,
    shot: shotId,
    type: typed.type,
    original: typed.original ?? null,
    corrected: typed.type === "corrected" ? corrected : null,
    verified_at: typed.verified_at,
    metadata: typed.metadata ?? {},
  };
  state().corrections.unshift(correction);
  return { status: 201, body: correction };
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

function publicGroup(g: MockGroup): Group {
  const { _ownedByOwner, ...rest } = g;
  return structuredClone(rest);
}

function checkGroupFields(input: Record<string, unknown>, creating: boolean): MockResponse | null {
  const allowed = ["name", "privacy", "description", "level", "city", "state", "country", "metadata", ...(creating ? ["type"] : [])];
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) return invalid("Extra inputs are not permitted", key, "parameter_invalid");
  }
  if (creating || "name" in input) {
    const name = input.name;
    if (name === null) return invalid("Value error, name can't be cleared", "name", "parameter_invalid");
    if (typeof name !== "string" || !name.trim()) return invalid("Value error, name must not be blank", "name", "parameter_invalid");
    if (name.trim().length > 100) return invalid("Value error, name must be at most 100 characters", "name", "parameter_invalid");
  }
  if (input.type !== undefined && !GROUP_TYPES.includes(input.type as Group["type"])) {
    return invalid(oneOf(GROUP_TYPES), "type", "parameter_invalid");
  }
  if (input.privacy !== undefined && input.privacy !== null && !GROUP_PRIVACY.includes(input.privacy as Group["privacy"])) {
    return invalid(oneOf(GROUP_PRIVACY), "privacy", "parameter_invalid");
  }
  if (input.level !== undefined && input.level !== null && !GROUP_LEVELS.includes(input.level as NonNullable<Group["level"]>)) {
    return invalid(`Value error, level must be one of ${GROUP_LEVELS.join(", ")}`, "level", "parameter_invalid");
  }
  const meta = metadataProblem(input.metadata);
  if (meta) return invalid(meta, "metadata", "parameter_invalid");
  return null;
}

const trimmedOrNull = (value: unknown) =>
  value === null || value === undefined ? null : String(value).trim() || null;

function createGroup(input: unknown): MockResponse {
  if (typeof input !== "object" || input === null) return invalid("Field required", "name", "parameter_invalid");
  const body = input as Record<string, unknown>;
  const problem = checkGroupFields(body, true);
  if (problem) return problem;
  const type = (body.type as Group["type"]) ?? "team";
  const created = group(`grp_${state().nextId++}`, String(body.name).trim(), {
    created: nowSeconds(),
    type,
    privacy: (body.privacy as Group["privacy"]) ?? (type === "team" ? "private" : "public"),
    description: trimmedOrNull(body.description),
    level: (body.level as Group["level"]) ?? null,
    city: trimmedOrNull(body.city),
    state: trimmedOrNull(body.state),
    country: trimmedOrNull(body.country),
    metadata: { ...((body.metadata as Record<string, string>) ?? {}) },
  });
  state().groups.push(created);
  return { status: 201, body: publicGroup(created) };
}

function updateGroup(g: MockGroup, input: unknown): MockResponse {
  if (!g.linked) return missing("group");
  if (g.default) return invalid("your organization's own group can't be changed", "id", "group_is_default", 409);
  if (!g._ownedByOwner) {
    return errorResponse(403, "invalid_request_error", "group_not_owned",
      "your account's owner doesn't own this group", { param: "id" });
  }
  const body = (input ?? {}) as Record<string, unknown>;
  const problem = checkGroupFields(body, false);
  if (problem) return problem;
  if (typeof body.name === "string") g.name = body.name.trim();
  if ("privacy" in body) g.privacy = (body.privacy as Group["privacy"]) ?? (g.type === "team" ? "private" : "public");
  if ("level" in body) g.level = (body.level as Group["level"]) ?? null;
  for (const key of ["description", "city", "state", "country"] as const) {
    if (key in body) g[key] = trimmedOrNull(body[key]);
  }
  if ("metadata" in body) {
    if (body.metadata === null) {
      g.metadata = {};
    } else {
      for (const [key, value] of Object.entries(body.metadata as Record<string, string>)) {
        if (value === "") delete g.metadata[key];
        else g.metadata[key] = value;
      }
    }
  }
  return { status: 200, body: publicGroup(g) };
}

function handleGroups(method: string, path: string, query: URLSearchParams, body: unknown, key?: string): MockResponse | null {
  const s = state();
  if (path === "/groups" && method === "POST") return withIdempotency(key, ["POST /groups", body], () => createGroup(body));
  if (path === "/groups" && method === "GET") {
    const linked = query.get("linked");
    const items = s.groups.filter(
      (g) => linked === null || g.linked === (linked === "true") ,
    ).filter((g) => g.linked || g._ownedByOwner);
    return { status: 200, body: page(items.map(publicGroup), query) };
  }
  const match = path.match(/^\/groups\/(grp_\w+)(?:\/(link|unlink))?$/);
  if (!match) return null;
  const g = s.groups.find((x) => x.id === match[1]);
  if (!g || (!g.linked && !g._ownedByOwner)) return missing("group");
  const action = match[2];
  if (action === "link" && method === "POST") {
    g.linked = true;
    return { status: 200, body: publicGroup(g) };
  }
  if (action === "unlink" && method === "POST") {
    if (!g.linked) return missing("group");
    if (g.default) return invalid("your organization's own group can't be unlinked", "id", "group_is_default", 409);
    g.linked = false;
    return { status: 200, body: publicGroup(g) };
  }
  if (action) return null;
  if (method === "GET") return { status: 200, body: publicGroup(g) };
  if (method === "POST") return updateGroup(g, body);
  if (method === "DELETE") {
    if (!g.linked) return missing("group");
    if (g.default) return invalid("your organization's own group can't be deleted", "id", "group_is_default", 409);
    if (!g._ownedByOwner) {
      return errorResponse(403, "invalid_request_error", "group_not_owned",
        "your account's owner doesn't own this group", { param: "id" });
    }
    s.groups = s.groups.filter((x) => x.id !== g.id);
    return { status: 200, body: { id: g.id, object: "group", deleted: true } };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Idempotency and paging
// ---------------------------------------------------------------------------

/** Key order and whitespace don't change a request. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Same key + same request → the stored response; same key + another request → 400. */
function withIdempotency(key: string | undefined, request: unknown, run: () => MockResponse): MockResponse {
  if (!key) return run();
  const s = state();
  const hash = canonical(request);
  const stored = s.idempotency.get(key);
  if (stored) {
    if (stored.hash !== hash) {
      return invalid("Idempotency-Key was already used with a different request", "Idempotency-Key", "idempotency_key_reused");
    }
    return { ...stored.response, headers: { ...(stored.response.headers ?? {}), "idempotent-replayed": "true" } };
  }
  const response = run();
  // Only a success is stored; a refusal can be fixed and retried with the same key.
  if (response.status === 201) s.idempotency.set(key, { hash, response });
  return response;
}

/** Offset paging (`limit` / `offset`) for the lists that use it. */
function page<T>(items: T[], query: URLSearchParams) {
  const limit = Math.min(Math.max(Number(query.get("limit") ?? 20) || 20, 1), 100);
  const offset = Math.max(Number(query.get("offset") ?? 0) || 0, 0);
  return {
    object: "list" as const,
    data: items.slice(offset, offset + limit),
    has_more: items.length > offset + limit,
    total_count: items.length,
  };
}

/** Cursor paging (`limit` / `starting_after`), newest first. */
function cursor<T extends { id: string }>(items: T[], query: URLSearchParams) {
  const limit = Math.min(Math.max(Number(query.get("limit") ?? 20) || 20, 1), 100);
  const after = query.get("starting_after");
  const start = after ? items.findIndex((x) => x.id === after) + 1 : 0;
  return {
    object: "list" as const,
    data: items.slice(start, start + limit),
    has_more: items.length > start + limit,
    total_count: items.length,
  };
}

function createdBetween(created: number | null, query: URLSearchParams): boolean {
  const gte = query.get("created[gte]");
  const lte = query.get("created[lte]");
  if (gte && (created ?? 0) < Number(gte)) return false;
  if (lte && (created ?? 0) > Number(lte)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Handlers — one per real endpoint
// ---------------------------------------------------------------------------

export function handleMock(
  method: string,
  path: string,
  query: URLSearchParams,
  body: unknown,
  idempotencyKey?: string,
): MockResponse {
  const s = state();
  s.sessions.forEach(advance);

  if (path === "/pricing" && method === "GET") return { status: 200, body: MOCK_PRICING };
  if (path === "/stats" && method === "GET") return { status: 200, body: { shots: 1_234_567, games: 20_000 } };

  if (path === "/balance" && method === "GET") {
    const balance: Balance = {
      object: "balance",
      currency: "usd",
      available_cents: s.creditCents - heldCents(),
      held_cents: heldCents(),
      credit_cents: s.creditCents,
      rate_cents_per_hour: MOCK_PRICING.rate_cents_per_hour,
      pro_rate_cents_per_hour: MOCK_PRICING.pro_rate_cents_per_hour,
      soonest_expiry: nowSeconds() + 365 * 24 * 3600,
    };
    return { status: 200, body: balance };
  }

  if (path === "/uploads" && method === "POST") {
    const input = body as { content_type?: string; size?: number };
    const contentType = input?.content_type ?? "video/mp4";
    const isImage = contentType in IMAGE_CONTENT_TYPES;
    if (!isImage && contentType !== "video/mp4" && contentType !== "video/quicktime") {
      return invalid("content_type must be video/mp4, video/quicktime, image/png, image/jpeg or image/webp", "content_type");
    }
    const size = Number(input?.size ?? 0);
    if (!(size > 0)) return invalid("Input should be greater than 0", "size", "parameter_invalid");
    if (size > MAX_UPLOAD_BYTES) return invalid(`Input should be less than or equal to ${MAX_UPLOAD_BYTES}`, "size", "parameter_invalid");
    if (isImage && size > MAX_IMAGE_BYTES) return invalid("images must be at most 5 MB", "size");
    const id = `up_${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`;
    s.uploads.set(id, { size, content_type: contentType, complete: false, stored: 0, head: null });
    const upload: Upload = {
      id,
      object: "upload",
      // Points back at this app so the mock PUT succeeds without cloud storage.
      upload_url: `/api/mock-upload/${id}`,
      content_type: contentType,
      size,
      expires_in_seconds: 7 * 24 * 3600,
    };
    return { status: 201, body: upload };
  }

  if (path === "/sessions" && method === "POST") {
    // The removed `duration_seconds` is ignored, so it can't change the digest either.
    const { duration_seconds: _ignored, ...request } = (body ?? {}) as Record<string, unknown>;
    return withIdempotency(idempotencyKey, ["POST /sessions", request], () => createSession(body as CreateSessionBody));
  }

  if (path === "/sessions" && method === "GET") {
    const status = query.get("status");
    const groupId = query.get("group");
    const items = s.sessions.filter((x) => (!status || x.status === status) && (!groupId || x.group === groupId));
    return { status: 200, body: cursor(items.map(publicSession), query) };
  }

  const correctionMatch = path.match(/^\/sessions\/(sess_\w+)\/shots\/(shot_\w+)\/corrections$/);
  if (correctionMatch) {
    const session = s.sessions.find((x) => x.id === correctionMatch[1]);
    if (!session) return missing("session");
    if (method === "POST") {
      return withIdempotency(idempotencyKey, ["POST correction", session.id, correctionMatch[2], body], () =>
        createCorrection(session, correctionMatch[2], body),
      );
    }
    if (method === "GET") {
      if (!session._shots.some((x) => x.id === correctionMatch[2])) return missing("shot");
      const items = s.corrections.filter((c) => c.session === session.id && c.shot === correctionMatch[2]);
      return { status: 200, body: page(items, query) };
    }
  }

  const sessionMatch = path.match(/^\/sessions\/(sess_\w+)(?:\/(highlights|shots|players))?$/);
  if (sessionMatch) {
    const session = s.sessions.find((x) => x.id === sessionMatch[1]);
    if (!session) return missing("session");
    const sub = sessionMatch[2] as "highlights" | "shots" | "players" | undefined;
    if (method === "DELETE" && !sub) return deleteSession(session);
    if (method === "GET") {
      if (!sub) return { status: 200, body: publicSession(session) };
      if (sub === "shots" && query.get("deleted") === "true") {
        return { status: 200, body: page(session._shots.filter((x) => x.deleted), query) };
      }
      const { url: _url, ...envelope } = session[sub];
      const all: unknown[] = sub === "shots" ? session._shots.filter((x) => !x.deleted) : envelope.data;
      return { status: 200, body: page(structuredClone(all), query) };
    }
  }

  const groups = handleGroups(method, path, query, body, idempotencyKey);
  if (groups) return groups;

  if (path === "/usage" && method === "GET") {
    const status = query.get("status");
    const items = s.usage.filter((x) => (!status || x.status === status) && createdBetween(x.created, query));
    return { status: 200, body: cursor(items, query) };
  }

  if (path === "/webhook_endpoints" && method === "POST") {
    const input = body as { url?: string; description?: string; enabled_events?: string[] };
    const problem = input?.url ? urlProblem(input.url) : "url is required";
    if (problem) return invalid(`url rejected: ${problem}`, "url");
    const endpoint: WebhookEndpoint = {
      id: `we_${s.nextId++}`,
      object: "webhook_endpoint",
      created: nowSeconds(),
      url: input.url!,
      status: "enabled",
      enabled_events: input.enabled_events?.length ? input.enabled_events : ["*"],
      description: input.description ?? null,
      secret: `hws_prod_${"MockSecret".padEnd(43, "0")}`,
    };
    s.endpoints.push(endpoint);
    return { status: 201, body: endpoint };
  }

  if (path === "/webhook_endpoints" && method === "GET") {
    return {
      status: 200,
      body: { object: "list", data: s.endpoints.map(({ secret, ...rest }) => rest), has_more: false, total_count: s.endpoints.length },
    };
  }

  const endpointMatch = path.match(/^\/webhook_endpoints\/(we_\d+)(\/test)?$/);
  if (endpointMatch) {
    const endpoint = s.endpoints.find((e) => e.id === endpointMatch[1]);
    if (!endpoint) return missing("webhook_endpoint");
    if (endpointMatch[2] && method === "POST") {
      // The mock never makes outbound requests. "Replay here" on /webhooks
      // exercises your receiver instead.
      return {
        status: 200,
        body: {
          object: "webhook_test",
          endpoint: endpoint.id,
          delivered: false,
          response_status: null,
          error: "Mock mode sends nothing. Use Replay here to post a signed event to this app's receiver.",
        },
      };
    }
    if (method === "DELETE") {
      s.endpoints = s.endpoints.filter((e) => e.id !== endpoint.id);
      return { status: 200, body: { id: endpoint.id, object: "webhook_endpoint", deleted: true } };
    }
    const { secret, ...rest } = endpoint;
    return { status: 200, body: rest };
  }

  if (path === "/events" && method === "GET") {
    const type = query.get("type");
    const sessionId = query.get("session");
    const items = s.events.filter(
      (e) => (!type || e.type === type) && (!sessionId || e.data.object.id === sessionId) && createdBetween(e.created, query),
    );
    return { status: 200, body: cursor(items, query) };
  }

  const eventMatch = path.match(/^\/events\/(evt_\w+)$/);
  if (eventMatch && method === "GET") {
    const event = s.events.find((e) => e.id === eventMatch[1]);
    return event ? { status: 200, body: event } : missing("event");
  }

  return errorResponse(404, "invalid_request_error", "resource_missing", `No such endpoint ${method} /v1${path}`);
}

/** Backs the fake upload URL so the chunked PUT path is exercised in mock mode. */
export function mockUploadExists(id: string): boolean {
  return state().uploads.has(id);
}

/**
 * Records a PUT to the fake upload URL: the first bytes (an image's format
 * is read from them) and whether the upload is now complete.
 */
export function recordMockUpload(id: string, update: { head?: Uint8Array; complete: boolean }): void {
  const upload = state().uploads.get(id);
  if (!upload) return;
  if (update.head && !upload.head) upload.head = update.head.slice(0, 12);
  if (update.complete) {
    upload.complete = true;
    upload.stored = upload.size;
  }
}

const CHUNK_MULTIPLE = 256 * 1024;

/**
 * A PUT to the fake upload URL, answered as Google Cloud Storage answers a
 * resumable upload: `308` with `Range: bytes=0-N` (or no `Range` when nothing
 * is stored) until the last byte, then `200`. A `bytes *\/size` probe reports
 * progress, so resume code can be tried against it.
 */
export function putMockUpload(
  id: string,
  contentRange: string | null,
  bytes: Uint8Array,
): { status: number; headers?: Record<string, string>; body?: unknown } {
  const upload = state().uploads.get(id);
  if (!upload) return { status: 404, body: { error: "no such upload session" } };
  const progress = () =>
    upload.complete
      ? { status: 200, body: { name: `${id}/video`, size: String(upload.size), contentType: upload.content_type } }
      : { status: 308, headers: upload.stored > 0 ? { Range: `bytes=0-${upload.stored - 1}` } : undefined };

  if (!contentRange) {
    recordMockUpload(id, { head: bytes, complete: true });
    return progress();
  }
  const probe = contentRange.match(/^bytes \*\/(\d+)$/);
  if (probe) return progress();

  const match = contentRange.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  if (!match || Number(match[3]) !== upload.size || Number(match[2]) < Number(match[1])) {
    return { status: 400, body: { error: "bad Content-Range" } };
  }
  const [start, end] = [Number(match[1]), Number(match[2])];
  const last = end + 1 >= upload.size;
  if (!last && (end - start + 1) % CHUNK_MULTIPLE !== 0) {
    return { status: 400, body: { error: "every chunk but the last must be a multiple of 256 KiB" } };
  }
  // A chunk past what's stored can't be kept: the 308 says where to resume.
  if (start > upload.stored || upload.complete) return progress();
  if (start === 0) recordMockUpload(id, { head: bytes, complete: false });
  upload.stored = Math.max(upload.stored, end + 1);
  if (upload.stored >= upload.size) upload.complete = true;
  return progress();
}
