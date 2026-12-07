/**
 * The `rosters` rules Hooper applies at submit, as documented in
 * https://developer.hooper.gg/sessions#rosters
 *
 * The API is the authority; this exists so the UI can show the `400` a
 * roster would get before you submit it, with the same `param`.
 */
import { SIDES, type RostersInput, type SessionOptions, type Side } from "./types";

export const MAX_ROSTER_PLAYERS = 200;
export const MAX_PLAYER_NAME = 50;
export const METADATA_MAX_KEYS = 20;
const JERSEY_PATTERN = /^\d{1,3}$/;

/** A refusal the API would send, in its envelope's terms. */
export type Refusal = { status: number; code: string; message: string; param: string };

/**
 * The number a jersey means. `"7"`, `"07"` and `"007"` are one number; `"00"`
 * is its own, because the detector tells it apart from `"0"`.
 */
export function coerceJersey(jersey: string): number | null {
  const trimmed = jersey.trim();
  if (trimmed === "00") return -1;
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

/** A JSON object — what the request model accepts where it expects a model. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function metadataProblem(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) return "metadata must be an object of string values";
  const entries = Object.entries(value);
  if (entries.length > METADATA_MAX_KEYS) return `metadata may hold at most ${METADATA_MAX_KEYS} keys`;
  for (const [key, v] of entries) {
    if (key.length > 40 || String(v).length > 500) return "metadata keys ≤ 40 chars, values ≤ 500 chars";
  }
  return null;
}

const invalid = (message: string, param: string): Refusal => ({
  status: 400,
  code: "parameter_invalid",
  message,
  param,
});

/**
 * The first refusal Hooper would give `rosters` with these `options`, or
 * null. Field validation runs first (`parameter_invalid`), then the
 * cross-field rules (`invalid_request`).
 */
export function checkRosters(
  rosters: RostersInput | null | undefined,
  options: Partial<SessionOptions> = {},
): Refusal | null {
  // `rosters` is optional on the request model, so null is the same as not sending it.
  if (rosters === undefined || rosters === null) return null;
  // Typed callers can't get here, but /submit and the mock check parsed JSON.
  if (!isObject(rosters)) return invalid("Input should be a valid dictionary", "rosters");

  const sides = SIDES.filter((side) => rosters[side] !== undefined && rosters[side] !== null);
  if (sides.length === 0) {
    return invalid("send a recording roster, an opponent roster, or both", "rosters");
  }

  for (const side of sides) {
    const roster = rosters[side]!;
    const base = `rosters.${side}`;
    if (!isObject(roster)) return invalid("Input should be a valid dictionary", base);
    if (roster.name != null && typeof roster.name !== "string") {
      return invalid("Input should be a valid string", `${base}.name`);
    }
    const teamMetadata = metadataProblem(roster.metadata);
    if (teamMetadata) return invalid(teamMetadata, `${base}.metadata`);

    const players = Array.isArray(roster.players) ? roster.players : [];
    if (players.length < 1 || players.length > MAX_ROSTER_PLAYERS) {
      return invalid(`a roster holds 1 to ${MAX_ROSTER_PLAYERS} players`, `${base}.players`);
    }
    for (const [index, player] of players.entries()) {
      const at = `${base}.players.${index}`;
      if (!isObject(player)) return invalid("Input should be a valid dictionary", at);
      if (typeof player.jersey !== "string" || !JERSEY_PATTERN.test(player.jersey)) {
        return invalid("jersey must be 1 to 3 digits, as a string", `${at}.jersey`);
      }
      if (player.name != null && (typeof player.name !== "string" || player.name.length > MAX_PLAYER_NAME)) {
        return invalid(`name must be a string of at most ${MAX_PLAYER_NAME} characters`, `${at}.name`);
      }
      const playerMetadata = metadataProblem(player.metadata);
      if (playerMetadata) return invalid(playerMetadata, `${at}.metadata`);
    }

    const numbers = players.map((player) => coerceJersey(player.jersey));
    const twice = players.find((_, i) => numbers.indexOf(numbers[i]) !== i);
    if (twice) {
      return invalid(`jersey ${twice.jersey} is listed twice on this team`, `${base}.players`);
    }
  }

  // Rosters are matched by number, so numbers must be read.
  if (options.jerseys === "disabled" || options.has_jerseys === false) {
    return {
      status: 400,
      code: "invalid_request",
      message: "rosters are matched by jersey number; send jerseys auto or enabled with them",
      param: "options.jerseys",
    };
  }
  for (const side of sides) {
    const option = options[`${side}_team_name` as const];
    if (option != null && rosters[side]?.name != null) {
      return {
        status: 400,
        code: "invalid_request",
        message: `send rosters.${side}.name or ${side}_team_name, not both`,
        param: `options.${side}_team_name`,
      };
    }
  }
  return null;
}

/** The name each side will carry as `teams.<side>.name` once submitted. */
export function teamNameFor(
  side: Side,
  rosters: RostersInput | null | undefined,
  options: Partial<SessionOptions> = {},
): string {
  return (
    rosters?.[side]?.name ??
    options[`${side}_team_name` as const] ??
    (side === "recording" ? "Team 1" : "Team 2")
  );
}

/** A league game: both sides named, each with the league's own ids. */
export const EXAMPLE_ROSTERS: RostersInput = {
  recording: {
    name: "Acme Varsity",
    metadata: { team_id: "lg-t-12" },
    players: [
      { jersey: "23", name: "Ana Silva", metadata: { player_id: "lg-4821" } },
      { jersey: "7", name: "Cleo Dias", metadata: { player_id: "lg-0937" } },
      { jersey: "12", name: "Maya Reis", metadata: { player_id: "lg-5510" } },
    ],
  },
  opponent: {
    name: "North High",
    metadata: { team_id: "lg-t-07" },
    players: [
      { jersey: "23", name: "Bea Costa", metadata: { player_id: "lg-7710" } },
      { jersey: "4", name: "Dora Lima", metadata: { player_id: "lg-7712" } },
    ],
  },
};
