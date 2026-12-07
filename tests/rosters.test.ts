/**
 * Roster rules must match the API's: the same refusal, with the same
 * `param`, so the preview on /submit never disagrees with the 400 the server
 * sends (https://developer.hooper.gg/sessions#rosters).
 */
import { describe, expect, it } from "vitest";
import { checkRosters, coerceJersey, EXAMPLE_ROSTERS, teamNameFor } from "../lib/hooper/rosters";

const one = (jersey: string) => ({ players: [{ jersey }] });

describe("coerceJersey — how the API compares jersey numbers", () => {
  it("treats leading zeros as the same number", () => {
    expect(coerceJersey("7")).toBe(coerceJersey("07"));
    expect(coerceJersey("007")).toBe(7);
  });

  it("keeps 00 apart from 0", () => {
    expect(coerceJersey("00")).toBe(-1);
    expect(coerceJersey("0")).toBe(0);
  });

  it("has no number for a non-numeric jersey", () => {
    expect(coerceJersey("5A")).toBeNull();
  });
});

describe("checkRosters", () => {
  it("accepts the documented league example", () => {
    expect(checkRosters(EXAMPLE_ROSTERS)).toBeNull();
  });

  it("accepts the same number on both teams", () => {
    expect(checkRosters({ recording: one("23"), opponent: one("23") })).toBeNull();
  });

  it("accepts one side alone", () => {
    expect(checkRosters({ opponent: one("4") })).toBeNull();
  });

  it("refuses an empty rosters object", () => {
    expect(checkRosters({})).toMatchObject({ status: 400, code: "parameter_invalid", param: "rosters" });
  });

  it("refuses an unknown side, which leaves no side at all", () => {
    expect(checkRosters({ home: one("1") } as never)).toMatchObject({ param: "rosters" });
  });

  it("refuses two teammates with the same number, 7 and 07 included", () => {
    const refusal = checkRosters({
      recording: { players: [{ jersey: "7" }, { jersey: "07" }] },
    });
    expect(refusal).toMatchObject({ code: "parameter_invalid", param: "rosters.recording.players" });
    expect(refusal?.message).toContain("listed twice");
  });

  it("refuses an empty or oversized player list", () => {
    expect(checkRosters({ recording: { players: [] } })).toMatchObject({ param: "rosters.recording.players" });
    const players = Array.from({ length: 201 }, (_, i) => ({ jersey: String(i % 1000) }));
    expect(checkRosters({ opponent: { players } })).toMatchObject({ param: "rosters.opponent.players" });
  });

  it("names the offending player's jersey, name and metadata", () => {
    expect(checkRosters({ opponent: { players: [{ jersey: "1" }, { jersey: "5A" }] } })).toMatchObject({
      param: "rosters.opponent.players.1.jersey",
    });
    expect(checkRosters({ recording: { players: [{ jersey: "1234" }] } })).toMatchObject({
      param: "rosters.recording.players.0.jersey",
    });
    expect(checkRosters({ recording: { players: [{ jersey: "1", name: "x".repeat(51) }] } })).toMatchObject({
      param: "rosters.recording.players.0.name",
    });
    const metadata = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, "v"]));
    expect(checkRosters({ recording: { players: [{ jersey: "1", metadata }] } })).toMatchObject({
      param: "rosters.recording.players.0.metadata",
    });
    expect(checkRosters({ recording: { metadata, players: [{ jersey: "1" }] } })).toMatchObject({
      param: "rosters.recording.metadata",
    });
  });

  it("refuses rosters when numbers won't be read", () => {
    expect(checkRosters(EXAMPLE_ROSTERS, { jerseys: "disabled" })).toMatchObject({
      code: "invalid_request",
      param: "options.jerseys",
    });
    expect(checkRosters(EXAMPLE_ROSTERS, { has_jerseys: false })).toMatchObject({ param: "options.jerseys" });
    expect(checkRosters(EXAMPLE_ROSTERS, { jerseys: "auto" })).toBeNull();
    expect(checkRosters(EXAMPLE_ROSTERS, { has_jerseys: true })).toBeNull();
  });

  it("refuses a side named by both its roster and the option", () => {
    expect(checkRosters(EXAMPLE_ROSTERS, { opponent_team_name: "North" })).toMatchObject({
      code: "invalid_request",
      param: "options.opponent_team_name",
    });
  });

  it("treats rosters: null as not sent, as the server does", () => {
    expect(checkRosters(null as never)).toBeNull();
    expect(checkRosters({ recording: null, opponent: one("4") } as never)).toBeNull();
  });

  it("refuses a rosters value that isn't an object, without throwing", () => {
    for (const value of [[], 5, "teams", true]) {
      expect(checkRosters(value as never), JSON.stringify(value)).toMatchObject({
        code: "parameter_invalid",
        param: "rosters",
      });
    }
    expect(checkRosters({ recording: "Acme" } as never)).toMatchObject({ param: "rosters.recording" });
    expect(checkRosters({ recording: { players: "23" } } as never)).toMatchObject({
      param: "rosters.recording.players",
    });
    expect(checkRosters({ opponent: { players: [null] } } as never)).toMatchObject({
      param: "rosters.opponent.players.0",
    });
  });

  it("lets the option name a side whose roster has no name", () => {
    expect(checkRosters({ recording: one("1") }, { recording_team_name: "Acme" })).toBeNull();
  });
});

describe("teamNameFor — what teams.<side>.name will read", () => {
  it("prefers the roster's name, then the option, then Hooper's default", () => {
    expect(teamNameFor("recording", EXAMPLE_ROSTERS)).toBe("Acme Varsity");
    expect(teamNameFor("recording", { recording: one("1") }, { recording_team_name: "Acme" })).toBe("Acme");
    expect(teamNameFor("recording", undefined)).toBe("Team 1");
    expect(teamNameFor("opponent", undefined)).toBe("Team 2");
  });
});
