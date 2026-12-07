/**
 * The `/v1` wire shapes, as the API reference documents them:
 * https://developer.hooper.gg/api-reference
 *
 * Every field here appears on a real response. Fields are never missing: a
 * session that hasn't finished has the same keys, with empty lists and nulls.
 */

export type SessionStatus = "queued" | "processing" | "processed" | "failed";
export type SourceType = "upload" | "url" | "veo";

/** One video of a `parts` session, echoed as it was submitted. */
export type SessionSourcePart = { type: SourceType; upload_id: string | null; url: string | null };

export type SessionSource = {
  type: SourceType | "parts";
  /** The upload's id for an upload source, otherwise null. */
  upload_id: string | null;
  /** The link you sent; for an upload, Hooper's storage path. */
  url: string | null;
  /** Each video of a `parts` session, in play order. Null otherwise. */
  parts: SessionSourcePart[] | null;
};

/**
 * Every list on the API, top-level or embedded in a session. Embedded lists
 * carry `url`, the endpoint that pages the rest when `has_more` is true.
 */
export type ListEnvelope<T> = {
  object: "list";
  data: T[];
  has_more: boolean;
  total_count?: number;
  url?: string;
};

/** The two sides. `players[].team_id` 1 is `recording`, 2 is `opponent`. */
export const SIDES = ["recording", "opponent"] as const;
export type Side = (typeof SIDES)[number];
export const TEAM_ID_OF: Record<Side, 1 | 2> = { recording: 1, opponent: 2 };

export type Team = { name: string | null; metadata: Record<string, string> };

export type BoxScore = {
  points: number;
  fg_2pt_att: number;
  fg_2pt_make: number;
  fg_3pt_att: number;
  fg_3pt_make: number;
  ft_att: number;
  ft_make: number;
  assist: number;
  rebound: number;
  /** `pro` only (0 otherwise). Together they can be fewer than `rebound`. */
  oreb: number;
  dreb: number;
  /** `pro` only (0 otherwise). */
  block: number;
  steal: number;
  turnover: number;
};

export type Player = {
  id: string;
  object: "player";
  /** The roster entry's name when the jersey matched, otherwise Hooper's. */
  name: string | null;
  jersey: string | null;
  user_id: string | null;
  /** 1 = recording, 2 = opponent, null when Hooper couldn't place them. */
  team_id: 1 | 2 | null;
  team_name: string | null;
  /** The matched roster entry's metadata — your own player id. `{}` otherwise. */
  metadata: Record<string, string>;
  stats: BoxScore;
};

export const HIGHLIGHT_RENDITIONS = [
  "default",
  "horizontal",
  "1080p",
  "720p",
  "480p",
  "360p",
  "240p",
  "144p",
] as const;

export type Highlight = {
  id: string;
  object: "highlight";
  shot: string | null;
  shot_index: number | null;
  length_seconds: number | null;
  is_lowlight: boolean;
  is_manual: boolean;
  /** The scorer, a `plr_…` id in `players`. */
  player: string | null;
  /** Signed URLs: valid at least 7 days. Re-fetch the session for fresh ones. */
  video: Record<(typeof HIGHLIGHT_RENDITIONS)[number], string | null>;
  preview: { default: string | null; horizontal: string | null };
  created: number | null;
};

export type ConfidenceLevel = "low" | "medium" | "high";

export type Shot = {
  id: string;
  object: "shot";
  index: number | null;
  start_seconds: number | null;
  end_seconds: number | null;
  /** When the ball reached the rim; null when it wasn't seen getting there. */
  rim_seconds: number | null;
  made: boolean | null;
  points: number | null;
  type: string;
  is_three_point: boolean | null;
  is_free_throw: boolean;
  is_fouled: boolean;
  location: {
    shot_image_normed: number[] | null;
    shot_world_normed: number[] | null;
    hoop_image_normed: number[] | null;
  };
  excitement_score: number | null;
  /** Each call rated; null when it wasn't checked. Treat `low` as "review this". */
  confidence: {
    made: ConfidenceLevel | null;
    jersey: ConfidenceLevel | null;
    team: ConfidenceLevel | null;
  };
  players: {
    scorer: string | null;
    assister: string | null;
    rebounder: string | null;
    /** `pro` only. */
    blocker: string | null;
  };
  highlight: string | null;
  /** True only on `GET …/shots?deleted=true`: a shot Hooper or a reviewer set aside. */
  deleted: boolean;
};

export type DeadTimeState = "stoppage" | "warmup" | "halftime" | "postgame" | "other";
export type DeadTimeSegment = { state: DeadTimeState; start_seconds: number; end_seconds: number };

export type SessionVideo = {
  url: string | null;
  preview_url: string | null;
  "1080p": string | null;
  "720p": string | null;
  "360p": string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
};

/** Why a session failed. See https://developer.hooper.gg/errors#session-failures */
export const SESSION_ERROR_CODES = [
  "no_hoops",
  "no_court",
  "no_shots",
  "pro_clips_failed",
  "video_too_large",
  "video_fps_too_low",
  "source_invalid",
  "source_unavailable",
  "source_too_slow",
  "insufficient_credits",
  "image_unavailable",
  "image_invalid",
  "image_too_large",
  "video_composition_failed",
  "timeout",
  "unknown",
] as const;
export type SessionErrorCode = (typeof SESSION_ERROR_CODES)[number];

export type SessionError = {
  code: SessionErrorCode | (string & {});
  message: string;
  /** Names the image (`branding.logo`) or the part (`source.parts.1`) at fault. */
  param?: string | null;
};

export const MODELS = ["flash", "pro"] as const;
export type Model = (typeof MODELS)[number];
export const FPS_VALUES = [30, 60] as const;
export type Fps = (typeof FPS_VALUES)[number];
export const BITRATES = ["original", "standard"] as const;
export type Bitrate = (typeof BITRATES)[number];
export const REGIONS = ["us"] as const;
export type Region = (typeof REGIONS)[number];

export type Session = {
  id: string;
  object: "session";
  created: number | null;
  status: SessionStatus;
  group: string | null;
  source: SessionSource;
  metadata: Record<string, string>;
  /** Which branding images the session carries — set at submit. */
  branding: { cover: boolean; logo: boolean };
  /** The highlights' frame rate, as submitted. */
  fps: Fps;
  /** `standard` for a `parts` session, whatever you sent. */
  bitrate: Bitrate;
  /** `"us"` when the GPU pass was pinned to US data centers (a fee), else null. */
  region: Region | null;
  /** `flash` or `pro`; null until the session is `processed`. */
  model: Model | null;
  /** `pro` only: stretches with no live play. `[]` otherwise. */
  dead_time: DeadTimeSegment[];
  /** Always present. A side you didn't name reads `Team 1` / `Team 2`. */
  teams: Record<Side, Team>;
  run_version: number | null;
  /** The measured length. `null` until the session is `processed`. */
  duration_seconds: number | null;
  /** What was held while running; the final charge once `processed`; 0 when `failed`. */
  cost_cents: number | null;
  /** The part of `cost_cents` that is the `region` fee (0 without `region`). */
  region_fee_cents: number | null;
  highlights: ListEnvelope<Highlight>;
  shots: ListEnvelope<Shot>;
  players: ListEnvelope<Player>;
  totals: BoxScore | null;
  video: SessionVideo;
  artifacts: {
    actions: string | null;
    balls: string | null;
    hoops: string | null;
    clusters: string | null;
  };
  error: SessionError | null;
};

export type Upload = {
  id: string;
  object: "upload";
  upload_url: string;
  content_type: string;
  size: number;
  expires_in_seconds: number;
};

export type Balance = {
  object: "balance";
  currency: string;
  available_cents: number;
  held_cents: number;
  credit_cents: number;
  /** Your Flash rate: 1080p, highlights at 30 fps. */
  rate_cents_per_hour: number;
  /** Your rate for `model: "pro"`. */
  pro_rate_cents_per_hour: number;
  soonest_expiry: number | null;
};

export type UsageEvent = {
  id: string;
  object: "usage_event";
  created: number | null;
  session: string | null;
  group: string | null;
  api_key: string | null;
  sku: string;
  status: "held" | "settled" | "voided";
  run_version: number;
  held_seconds: number;
  quantity_seconds: number;
  /** The whole rate charged, `region` fee included. */
  rate_cents_per_hour: number;
  region_fee_cents_per_hour: number;
  cost_cents: number;
  region_fee_cents: number;
  settled_at: number | null;
  voided_at: number | null;
};

export type RateTier = {
  /** `1080p` is a source up to 1080p; `2k` one above it, up to 2560×1440. */
  resolution: "1080p" | "2k";
  fps: Fps;
  multiplier: number;
  rate_cents_per_hour: number;
  rate_usd_per_second: string;
};

/** `GET /v1/pricing` — public, no key. The list price; your own is on the balance. */
export type Pricing = {
  object: "pricing";
  currency: string;
  rate_cents_per_hour: number;
  rate_usd_per_second: string;
  fps_60_rate_cents_per_hour: number;
  fps_60_rate_usd_per_second: string;
  rates: RateTier[];
  pro_rate_cents_per_hour: number;
  pro_rate_usd_per_second: string;
  pro_rates: RateTier[];
  regions: { region: Region; fee_cents_per_hour: number; fee_usd_per_second: string }[];
  trial_credit_cents: number;
  trial_seconds_of_video: number;
  credit_expiry_months: number;
  min_purchase_cents: number;
  max_purchase_cents: number;
  examples: { seconds: number; cost_cents: number }[];
  limits: {
    max_video_bytes: number;
    fps_60_max_video_bytes: number;
    max_video_long_edge: number;
    max_video_short_edge: number;
    requests_per_minute: number;
  };
  pricing_url: string;
  docs_url: string;
};

/** `GET /v1/stats` — public, no key. Hooper-wide totals. */
export type Stats = { shots: number; games: number };

export const GROUP_TYPES = ["team", "pickup"] as const;
export const GROUP_PRIVACY = ["public", "private", "hidden"] as const;
export const GROUP_LEVELS = [
  "youth",
  "aau-club",
  "high-school",
  "college",
  "adult-league",
  "recreational",
  "intramural",
  "semi-pro",
  "pro",
] as const;

export type Group = {
  id: string;
  object: "group";
  created: number;
  name: string;
  type: (typeof GROUP_TYPES)[number];
  privacy: (typeof GROUP_PRIVACY)[number];
  description: string | null;
  level: (typeof GROUP_LEVELS)[number] | null;
  city: string | null;
  state: string | null;
  country: string | null;
  metadata: Record<string, string>;
  /** True for your organization's groups; false for ones you could link. */
  linked: boolean;
  /** Your organization's own private group, where sessions without `group` land. */
  default: boolean;
};

export type GroupFields = {
  name?: string;
  privacy?: Group["privacy"] | null;
  description?: string | null;
  level?: Group["level"];
  city?: string | null;
  state?: string | null;
  country?: string | null;
  /** On update, merged per key; a key set to "" is removed. */
  metadata?: Record<string, string> | null;
};

export type CreateGroupBody = GroupFields & { name: string; type?: Group["type"] };

/** A player in a correction: a `plr_…` id, or a side plus a jersey number. */
export type CorrectionPlayer = { player: string } | { team: Side; jersey: string };

/** What a correction says about a shot. Leave a field out and it stays as detected. */
export type ShotState = {
  made?: boolean;
  is_three_point?: boolean;
  is_free_throw?: boolean;
  is_fouled?: boolean;
  /** A role set to null means nobody. */
  players?: Partial<Record<"scorer" | "assister" | "rebounder", CorrectionPlayer | null>>;
};

export const CORRECTION_TYPES = ["confirmed", "corrected", "deleted"] as const;
export type CorrectionType = (typeof CORRECTION_TYPES)[number];

export type CreateShotCorrectionBody = {
  type: CorrectionType;
  /** `corrected` only: just the fields that changed. */
  corrected?: ShotState;
  /** Optional: what your reviewer saw before deciding. */
  original?: ShotState;
  /** When your reviewer decided, in Unix seconds. The latest decision wins. */
  verified_at: number;
  metadata?: Record<string, string>;
};

export type ShotCorrection = {
  id: string;
  object: "shot_correction";
  created: number;
  session: string;
  shot: string;
  type: CorrectionType;
  original: ShotState | null;
  corrected: ShotState | null;
  verified_at: number;
  metadata: Record<string, string>;
};

export type WebhookEndpoint = {
  id: string;
  object: "webhook_endpoint";
  created: number | null;
  url: string;
  status: "enabled" | "disabled";
  enabled_events: string[];
  description: string | null;
  /** Present exactly once, on the create response. */
  secret?: string;
};

export type WebhookTestResult = {
  object: "webhook_test";
  endpoint: string;
  delivered: boolean;
  response_status: number | null;
  error: string | null;
};

export type EventType = "session.processed" | "session.failed";

export type ApiEvent = {
  id: string;
  object: "event";
  type: EventType;
  created: number;
  data: { object: Session };
};

export type DeletedObject = { id: string; object: string; deleted: true };

export type ErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "insufficient_credits"
  | "rate_limit_error"
  | "api_error";

/** The one error envelope. Branch on `type`, then `code`; never parse `message`. */
export type ApiErrorBody = {
  error: {
    type: ErrorType;
    code: string;
    message: string;
    /** The field at fault, dotted, list items by index: `source.parts.1.upload_id`. */
    param?: string | null;
    /** 402 carries these. */
    needed_cents?: number;
    available_cents?: number;
    /** 402 adds this when you own credit but all of it is reserved for videos in progress. */
    held_cents?: number;
  };
};

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

/** Option values. Case-sensitive; anything else is a 400 `parameter_invalid`. */
export const SESSION_TYPES = ["solo", "1v1", "2v2", "3v3", "4v4", "5v5"] as const;
export const SESSION_MODES = ["game", "practice", "shootaround"] as const;
export const CAMERA_SETUPS = ["stationary", "panning"] as const;
export const JERSEYS = ["auto", "enabled", "disabled"] as const;
export const COURT_TYPES = ["high_school", "ncaa_women", "ncaa_men", "fiba", "wnba", "nba"] as const;
export const RECORDING_SETUPS = ["tripod", "ground"] as const;

export type SessionTypeOption = (typeof SESSION_TYPES)[number];
export type SessionModeOption = (typeof SESSION_MODES)[number];
export type CameraSetupOption = (typeof CAMERA_SETUPS)[number];
export type JerseysOption = (typeof JERSEYS)[number];
export type CourtTypeOption = (typeof COURT_TYPES)[number];
export type RecordingSetupOption = (typeof RECORDING_SETUPS)[number];

export type SessionOptions = {
  session_type: SessionTypeOption;
  session_mode?: SessionModeOption | null;
  point_system?: 1 | 2 | 3 | null;
  court_type?: CourtTypeOption | null;
  camera_setup?: CameraSetupOption | null;
  recording_setup?: RecordingSetupOption | null;
  /** `auto` (default) lets Hooper decide from the video; the others lock it. */
  jerseys?: JerseysOption | null;
  /** Deprecated alias of `jerseys`: true = enabled, false = disabled. Never send both. */
  has_jerseys?: boolean;
  num_players?: number | null;
  recording_team_name?: string | null;
  opponent_team_name?: string | null;
  /** `flash` (default) or `pro`: the full stat sheet and dead time, at the pro rate. */
  model?: Model;
};

/** One video. `type` is optional: Hooper derives it from the fields and the host. */
export type SingleSourceInput =
  | { type: "upload"; upload_id: string }
  | { type?: "url"; url: string }
  | { type: "veo"; url: string };

/** 2 to 10 videos of one game, in play order. Each part is a single source. */
export type PartsSourceInput = { type?: "parts"; parts: SingleSourceInput[] };

export type SourceInput = SingleSourceInput | PartsSourceInput;

/** One branding image: a public https URL or an image `upload_id`, never both. */
export type BrandingAssetInput = { url: string } | { upload_id: string };

export type BrandingInput = {
  /** Full-frame for the first 5 seconds of the processed video. */
  cover?: BrandingAssetInput;
  /** Lower-right corner of the game footage and every highlight. */
  logo?: BrandingAssetInput;
};

export type RosterPlayerInput = {
  /** 1 to 3 digits, as a string. `"7"` and `"07"` are the same number. */
  jersey: string;
  name?: string;
  metadata?: Record<string, string>;
};

export type RosterInput = {
  /** Names the side — the same as `recording_team_name` / `opponent_team_name`. */
  name?: string;
  metadata?: Record<string, string>;
  /** 1 to 200 players, each with a different number. */
  players: RosterPlayerInput[];
};

export type RostersInput = Partial<Record<Side, RosterInput>>;

export type CreateSessionBody = {
  source: SourceInput;
  group?: string;
  metadata?: Record<string, string>;
  options?: Partial<SessionOptions>;
  branding?: BrandingInput;
  /** null is the same as leaving it out. */
  rosters?: RostersInput | null;
  /** Highlights' frame rate. 60 costs 1.25× and needs a source of at least 50 fps. */
  fps?: Fps;
  /** `original` (default) cuts highlights at your video's own bitrate. Same price. */
  bitrate?: Bitrate;
  /** `"us"` keeps the GPU analysis in US data centers, for a fee per hour. */
  region?: Region | null;
};
