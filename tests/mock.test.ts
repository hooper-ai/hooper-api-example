/**
 * Fixture mode stands in for the API on the deployed demo, so it has to
 * behave like it: the trial balance, holds capped at it, the measure step,
 * roster names on the players, and the refusals.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleMock, putMockUpload, recordMockUpload, resetMock } from "../lib/hooper/mock";
import { EXAMPLE_ROSTERS } from "../lib/hooper/rosters";
import type { Balance, Group, ListEnvelope, Pricing, Session, Shot, ShotCorrection, UsageEvent } from "../lib/hooper/types";

const VIDEO = { source: { url: "https://cdn.example.com/game.mp4" } };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

const post = (path: string, body: unknown, key?: string) =>
  handleMock("POST", path, new URLSearchParams(), body, key);
const get = (path: string, query = "") => handleMock("GET", path, new URLSearchParams(query), undefined);
const del = (path: string) => handleMock("DELETE", path, new URLSearchParams(), undefined);
const param = (response: { body: unknown }) => (response.body as { error: { code: string; param: string | null } }).error;
const balance = () => get("/balance").body as Balance;
const at = (seconds: number) => vi.setSystemTime(new Date(Date.UTC(2026, 9, 9, 12, 0, seconds)));

function imageUpload(head: Uint8Array = PNG): string {
  const created = post("/uploads", { content_type: "image/png", size: 4096 });
  const id = (created.body as { id: string }).id;
  recordMockUpload(id, { head, complete: true });
  return id;
}

/** A tiny finished video upload: its hold is a cent, so many fit in the trial. */
function videoSource() {
  const created = post("/uploads", { content_type: "video/mp4", size: 4096 });
  const id = (created.body as { id: string }).id;
  recordMockUpload(id, { complete: true });
  return { source: { type: "upload", upload_id: id } };
}

beforeEach(() => {
  resetMock();
  vi.useFakeTimers();
  at(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("credit", () => {
  it("starts with the free trial /v1/pricing publishes", () => {
    const pricing = get("/pricing").body as Pricing;
    expect(pricing.trial_credit_cents).toBe(1500);
    expect(balance()).toMatchObject({ credit_cents: 1500, held_cents: 0, available_cents: 1500 });
  });

  it("holds a URL source's 2 hours, caps the next hold at what's left, then refuses", () => {
    const first = post("/sessions", VIDEO);
    expect(first.status).toBe(201);
    expect(first.headers?.["x-hooper-cost-cents"]).toBe("1440"); // 2 h at 720¢/h

    // 60¢ left: the next submit is held at what it covers, not refused.
    const second = post("/sessions", VIDEO);
    expect(second.status).toBe(201);
    expect(second.headers?.["x-hooper-cost-cents"]).toBe("60");

    const third = post("/sessions", VIDEO);
    expect(third.status).toBe(402);
    expect(third.body).toMatchObject({
      error: { code: "insufficient_credits", needed_cents: 1440, available_cents: 0, held_cents: 1500 },
    });
  });

  it("resizes the hold to the measured length, then settles it", () => {
    const created = post("/sessions", { ...VIDEO, metadata: { demo_source_seconds: "2460" } });
    const id = (created.body as Session).id;

    at(7); // past queued: measured
    const usage = (get("/usage").body as { data: UsageEvent[] }).data[0];
    expect(usage).toMatchObject({ status: "held", held_seconds: 2461, cost_cents: 493 });
    expect(balance().available_cents).toBe(1500 - 493);

    at(30); // terminal
    const session = get(`/sessions/${id}`).body as Session;
    expect(session).toMatchObject({ status: "processed", duration_seconds: 2460, cost_cents: 492, model: "flash" });
    expect(balance()).toMatchObject({ credit_cents: 1008, held_cents: 0 });
  });

  it("fails a video longer than the credit at the measure step, charging nothing", () => {
    const created = post("/sessions", { ...VIDEO, metadata: { demo_source_seconds: "9000" } });
    const id = (created.body as Session).id;
    at(7);
    const session = get(`/sessions/${id}`).body as Session;
    expect(session).toMatchObject({ status: "failed", cost_cents: 0, error: { code: "insufficient_credits" } });
    expect(balance()).toMatchObject({ credit_cents: 1500, held_cents: 0 });
    // Voided events keep quantity_seconds at the held seconds; only the cost is zeroed.
    const usage = (get("/usage").body as { data: UsageEvent[] }).data[0];
    expect(usage).toMatchObject({ status: "voided", cost_cents: 0, held_seconds: 7200, quantity_seconds: 7200 });
  });
});

describe("rosters", () => {
  it("names the matched players with your metadata, and leaves the rest unnamed", () => {
    const created = post("/sessions", { ...VIDEO, rosters: EXAMPLE_ROSTERS, options: { jerseys: "enabled" } });
    const queued = created.body as Session;
    expect(queued.teams).toEqual({
      recording: { name: "Acme Varsity", metadata: { team_id: "lg-t-12" } },
      opponent: { name: "North High", metadata: { team_id: "lg-t-07" } },
    });
    expect(queued.players).toMatchObject({ data: [], total_count: 0 });

    at(30);
    const session = get(`/sessions/${queued.id}`).body as Session;
    const byJersey = (jersey: string | null, team: 1 | 2 | null) =>
      session.players.data.find((p) => p.jersey === jersey && p.team_id === team);
    expect(byJersey("23", 1)).toMatchObject({
      name: "Ana Silva",
      team_name: "Acme Varsity",
      metadata: { player_id: "lg-4821" },
    });
    // The same number on the other side is the other side's player.
    expect(byJersey("23", 2)).toMatchObject({ name: "Bea Costa", metadata: { player_id: "lg-7710" } });
    // Not on the roster, and not placed on a side: unnamed, metadata {}.
    expect(byJersey("34", 1)).toMatchObject({ name: null, metadata: {} });
    expect(byJersey(null, null)).toMatchObject({ name: null, team_name: null, metadata: {} });
    // highlight.player points at a plr_ id in players.
    const ids = new Set(session.players.data.map((p) => p.id));
    expect(session.highlights.data.every((h) => h.player && ids.has(h.player))).toBe(true);
  });

  it("answers rosters: null and non-object rosters like the server, never with a 500", () => {
    expect(post("/sessions", { ...videoSource(), rosters: null }).status).toBe(201);
    for (const rosters of [[], 5, { opponent: { players: [null] } }]) {
      const response = post("/sessions", { ...videoSource(), rosters });
      expect(response.status, JSON.stringify(rosters)).toBe(400);
      expect((response.body as { error: { code: string } }).error.code).toBe("parameter_invalid");
    }
  });

  it("refuses what the server refuses, before any hold", () => {
    const refused = [
      [{ rosters: {} }, "rosters"],
      [{ rosters: { recording: { players: [{ jersey: "7" }, { jersey: "07" }] } } }, "rosters.recording.players"],
      [{ rosters: EXAMPLE_ROSTERS, options: { jerseys: "disabled" } }, "options.jerseys"],
      [{ rosters: EXAMPLE_ROSTERS, options: { recording_team_name: "Acme" } }, "options.recording_team_name"],
      [{ options: { jerseys: "enabled", has_jerseys: true } }, "options"],
      [{ options: { camera_setup: "STATIONARY" } }, "options.camera_setup"],
    ] as const;
    for (const [extra, param] of refused) {
      const response = post("/sessions", { ...VIDEO, ...extra });
      expect(response.status, param).toBe(400);
      expect((response.body as { error: { param: string } }).error.param).toBe(param);
    }
    expect(balance().held_cents).toBe(0);
  });
});

describe("branding", () => {
  it("echoes which images the session carries, and reuses one upload", () => {
    const logo = imageUpload();
    for (let i = 0; i < 2; i += 1) {
      const response = post("/sessions", { ...videoSource(), branding: { logo: { upload_id: logo } } });
      expect(response.status).toBe(201);
      expect(response.headers?.["x-hooper-cost-cents"]).toBe("1");
      expect((response.body as Session).branding).toEqual({ cover: false, logo: true });
    }
  });

  it("refuses an upload that isn't an image, or never finished", () => {
    const notImage = imageUpload(new TextEncoder().encode("<html>......"));
    expect(post("/sessions", { ...VIDEO, branding: { logo: { upload_id: notImage } } }).body).toMatchObject({
      error: { code: "image_invalid", param: "branding.logo.upload_id" },
    });
    const unfinished = (post("/uploads", { content_type: "image/png", size: 10 }).body as { id: string }).id;
    const response = post("/sessions", { ...VIDEO, branding: { cover: { upload_id: unfinished } } });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: { code: "upload_incomplete", param: "branding.cover.upload_id" } });
  });

  it("refuses an image over 5 MB at upload", () => {
    expect(post("/uploads", { content_type: "image/png", size: 5 * 1024 * 1024 + 1 }).body).toMatchObject({
      error: { param: "size" },
    });
  });

  it("fails the session naming the image when its URL doesn't answer", () => {
    const created = post("/sessions", {
      ...VIDEO,
      metadata: { demo_fail: "image_unavailable" },
      branding: { cover: { url: "https://cdn.example.com/cover.jpg" } },
    });
    at(7);
    const session = get(`/sessions/${(created.body as Session).id}`).body as Session;
    expect(session).toMatchObject({
      status: "failed",
      cost_cents: 0,
      error: { code: "image_unavailable", param: "branding.cover" },
    });
  });

  it("counts the cover's 5 seconds in the measured length", () => {
    const created = post("/sessions", {
      ...VIDEO,
      metadata: { demo_source_seconds: "600" },
      branding: { cover: { url: "https://cdn.example.com/cover.jpg" } },
    });
    at(30);
    expect(get(`/sessions/${(created.body as Session).id}`).body).toMatchObject({ duration_seconds: 605 });
  });
});

describe("idempotency", () => {
  it("replays the same body and refuses a changed one", () => {
    const first = post("/sessions", VIDEO, "key-1");
    const replay = post("/sessions", { ...VIDEO, duration_seconds: 5412 }, "key-1");
    expect(replay.headers?.["idempotent-replayed"]).toBe("true");
    expect((replay.body as Session).id).toBe((first.body as Session).id);

    const changed = post("/sessions", { ...VIDEO, metadata: { x: "1" } }, "key-1");
    expect(changed.body).toMatchObject({ error: { code: "idempotency_key_reused" } });
  });
});

describe("analysis options", () => {
  it("prices fps 60, pro and the US region into the hold", () => {
    const rates = [
      [{}, 1440],
      [{ fps: 60 }, 1800], // 900¢/h
      [{ options: { model: "pro" } }, 2160], // 1080¢/h — more than the trial: capped at it
      [{ region: "us" }, 1508], // (720 + 34)¢/h
    ] as const;
    for (const [extra, cents] of rates) {
      resetMock();
      const response = post("/sessions", { ...VIDEO, ...extra });
      expect(response.status, JSON.stringify(extra)).toBe(201);
      expect(response.headers?.["x-hooper-cost-cents"], JSON.stringify(extra)).toBe(String(Math.min(cents, 1500)));
    }
  });

  it("echoes fps, bitrate and region, and fills model once processed", () => {
    const created = post("/sessions", { ...VIDEO, fps: 60, bitrate: "standard", region: "us", options: { model: "pro" } });
    const queued = created.body as Session;
    expect(queued).toMatchObject({ fps: 60, bitrate: "standard", region: "us", model: null });
    at(30);
    const done = get(`/sessions/${queued.id}`).body as Session;
    expect(done.model).toBe("pro");
    expect(done.region_fee_cents).toBeGreaterThan(0);
    expect(done.dead_time.length).toBeGreaterThan(0);
    expect(done.totals).toHaveProperty("block");
  });

  it("refuses values the API doesn't take, naming the field", () => {
    const refused = [
      [{ fps: 24 }, "fps"],
      [{ bitrate: "high" }, "bitrate"],
      [{ region: "eu" }, "region"],
      [{ options: { model: "turbo" } }, "options.model"],
    ] as const;
    for (const [extra, field] of refused) {
      const response = post("/sessions", { ...VIDEO, ...extra });
      expect(response.status, field).toBe(400);
      expect(param(response).param).toBe(field);
    }
  });

  it("re-prices a source above 1080p at the measure step", () => {
    const created = post("/sessions", { ...VIDEO, metadata: { demo_source_seconds: "600", demo_resolution: "2k" } });
    at(30);
    const done = get(`/sessions/${(created.body as Session).id}`).body as Session;
    expect(done.cost_cents).toBe(180); // 600 s at 1080¢/h (1.5×)
  });
});

describe("sources", () => {
  it("refuses a YouTube page as source_not_video", () => {
    const response = post("/sessions", { source: { url: "https://www.youtube.com/watch?v=abc" } });
    expect(response.status).toBe(400);
    expect(param(response)).toMatchObject({ code: "source_not_video", param: "source.url" });
  });

  it("joins parts into one standard-bitrate session", () => {
    const parts = [
      { url: "https://cdn.example.com/first-half.mp4" },
      { url: "https://cdn.example.com/second-half.mp4" },
    ];
    const created = post("/sessions", { source: { parts } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ bitrate: "standard", source: { parts: [{}, {}] } });
    // Links in parts hold the 2-hour default once, not per part.
    expect(created.headers?.["x-hooper-cost-cents"]).toBe("1440");
  });

  it("refuses what parts can't do", () => {
    const two = [{ url: "https://cdn.example.com/a.mp4" }, { url: "https://cdn.example.com/b.mp4" }];
    const refused = [
      [{ source: { parts: [two[0]] } }, "source.parts"],
      [{ source: { parts: two }, fps: 60 }, "fps"],
      [{ source: { parts: two }, bitrate: "original" }, "bitrate"],
      [{ source: { parts: [two[0], two[0]] } }, "source.parts.1"],
    ] as const;
    for (const [body, field] of refused) {
      const response = post("/sessions", body);
      expect(response.status, field).toBe(400);
      expect(param(response).param).toBe(field);
    }
  });
});

describe("shot corrections", () => {
  function processed(): Session {
    const created = post("/sessions", { ...VIDEO, metadata: { demo_source_seconds: "600" } });
    at(30);
    return get(`/sessions/${(created.body as Session).id}`).body as Session;
  }
  const shots = (id: string, query = "") => (get(`/sessions/${id}/shots`, query).body as ListEnvelope<Shot>).data;

  it("deletes a shot, moves it to ?deleted=true, and takes it out of the totals", () => {
    const session = processed();
    const made = shots(session.id).find((shot) => shot.made && shot.points)!;
    const response = post(
      `/sessions/${session.id}/shots/${made.id}/corrections`,
      { type: "deleted", verified_at: 1_791_000_000 },
      "review-1",
    );
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ object: "shot_correction", type: "deleted", shot: made.id });

    expect(shots(session.id).some((shot) => shot.id === made.id)).toBe(false);
    expect(shots(session.id, "deleted=true").find((shot) => shot.id === made.id)).toMatchObject({ deleted: true });
    const after = get(`/sessions/${session.id}`).body as Session;
    expect(after.totals!.points).toBe(session.totals!.points - made.points!);
  });

  it("lets the latest verified_at win", () => {
    const session = processed();
    const shot = shots(session.id).find((x) => x.made !== null)!;
    const path = `/sessions/${session.id}/shots/${shot.id}/corrections`;
    post(path, { type: "corrected", corrected: { made: !shot.made }, verified_at: 1_791_000_200 });
    // An older decision arriving late is recorded, but doesn't overwrite the newer one.
    post(path, { type: "corrected", corrected: { made: shot.made }, verified_at: 1_791_000_100 });
    expect(shots(session.id).find((x) => x.id === shot.id)!.made).toBe(!shot.made);
    expect((get(path).body as ListEnvelope<ShotCorrection>).data).toHaveLength(2);
  });

  it("refuses a verified_at far in the future, and an unknown shot", () => {
    const session = processed();
    const shot = shots(session.id)[0];
    const late = post(`/sessions/${session.id}/shots/${shot.id}/corrections`, {
      type: "confirmed",
      verified_at: Math.floor(Date.now() / 1000) + 3600,
    });
    expect(param(late).param).toBe("verified_at");
    const missing = post(`/sessions/${session.id}/shots/shot_nope/corrections`, { type: "confirmed", verified_at: 1 });
    expect(missing.status).toBe(404);
  });
});

describe("deleting a session", () => {
  it("refuses while it runs, then deletes it for good", () => {
    const id = (post("/sessions", VIDEO).body as Session).id;
    const early = del(`/sessions/${id}`);
    expect(early.status).toBe(409);
    expect(param(early).code).toBe("session_not_deletable");

    at(30);
    expect(del(`/sessions/${id}`).body).toEqual({ id, object: "session", deleted: true });
    expect(get(`/sessions/${id}`).status).toBe(404);
  });
});

describe("groups", () => {
  const groups = (linked: boolean) =>
    (get("/groups", `linked=${linked}`).body as ListEnvelope<Group>).data.map((g) => g.name);

  it("creates once per Idempotency-Key", () => {
    const body = { name: "Acme Varsity", type: "team" };
    const first = post("/groups", body, "grp-key");
    const again = post("/groups", body, "grp-key");
    expect(first.status).toBe(201);
    expect(again.headers?.["idempotent-replayed"]).toBe("true");
    expect((again.body as Group).id).toBe((first.body as Group).id);
    expect(groups(true).filter((name) => name === "Acme Varsity")).toHaveLength(1);
  });

  it("links and unlinks a team, and never touches the default group", () => {
    expect(groups(false)).toContain("Acme JV");
    const jv = (get("/groups", "linked=false").body as ListEnvelope<Group>).data[0];
    expect(post(`/groups/${jv.id}/link`, undefined).status).toBe(200);
    expect(groups(true)).toContain("Acme JV");
    expect(post(`/groups/${jv.id}/unlink`, undefined).status).toBe(200);
    expect(groups(false)).toContain("Acme JV");

    const own = (get("/groups", "linked=true").body as ListEnvelope<Group>).data.find((g) => g.default)!;
    expect(param(del(`/groups/${own.id}`)).code).toBe("group_is_default");
  });

  it("sends a session only to a linked group", () => {
    const jv = (get("/groups", "linked=false").body as ListEnvelope<Group>).data[0];
    const response = post("/sessions", { ...VIDEO, group: jv.id });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(param(response).param).toBe("group");
  });
});

describe("public endpoints", () => {
  it("serves /pricing and /stats", () => {
    expect(get("/pricing").body).toMatchObject({ object: "pricing", rate_cents_per_hour: 720, pro_rate_cents_per_hour: 1080 });
    expect(get("/stats").body).toMatchObject({ shots: expect.any(Number), games: expect.any(Number) });
  });
});

describe("the upload URL", () => {
  const KiB256 = 256 * 1024;
  const create = (size: number) => (post("/uploads", { content_type: "video/mp4", size }).body as { id: string }).id;
  const probe = (id: string, size: number) => putMockUpload(id, `bytes */${size}`, new Uint8Array());

  it("answers a resume probe as Cloud Storage does", () => {
    const size = 2 * KiB256 + 10;
    const id = create(size);
    expect(probe(id, size)).toMatchObject({ status: 308, headers: undefined }); // nothing stored: start at 0

    const first = putMockUpload(id, `bytes 0-${KiB256 - 1}/${size}`, new Uint8Array(KiB256));
    expect(first).toMatchObject({ status: 308, headers: { Range: `bytes=0-${KiB256 - 1}` } });
    expect(probe(id, size).headers).toEqual({ Range: `bytes=0-${KiB256 - 1}` });

    const rest = putMockUpload(id, `bytes ${KiB256}-${size - 1}/${size}`, new Uint8Array(size - KiB256));
    expect(rest.status).toBe(200);
    expect(probe(id, size).status).toBe(200);
  });

  it("refuses a chunk that isn't 256 KiB-aligned, and keeps nothing past a gap", () => {
    const size = 4 * KiB256;
    const id = create(size);
    expect(putMockUpload(id, `bytes 0-99/${size}`, new Uint8Array(100)).status).toBe(400);
    const skipped = putMockUpload(id, `bytes ${KiB256}-${2 * KiB256 - 1}/${size}`, new Uint8Array(KiB256));
    expect(skipped).toMatchObject({ status: 308, headers: undefined });
  });

  it("is a 404 for an unknown upload", () => {
    expect(putMockUpload("up_nope", null, new Uint8Array(1)).status).toBe(404);
  });
});
