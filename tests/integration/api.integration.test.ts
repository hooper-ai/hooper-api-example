/**
 * The `/v1` API end to end, over HTTP: the public endpoints, rosters,
 * branding, the analysis options, several-video sources, groups, shot
 * corrections, deletes, and holds that are capped at the balance and never
 * sized by the client. Run it against the API, or against this app's mock,
 * to check both behave as documented — see tests/integration/README.md.
 *
 * Every refusal is checked to happen before a hold. Submits that succeed are
 * opt-in (HOOPER_INTEGRATION_SUBMIT=1): on a deployed stack each one is a
 * real job and a real hold.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { USER_AGENT } from "@/lib/hooper/client";
import { costCentsFor, DEFAULT_HOLD_SECONDS, quoteHold, uploadHoldSeconds } from "@/lib/hooper/cost";
import { EXAMPLE_ROSTERS } from "@/lib/hooper/rosters";
import type { Balance, Group, ListEnvelope, Pricing, Session, Stats, Upload, UsageEvent } from "@/lib/hooper/types";

const env = process.env;
/** The `/v1` root. Override it to run the suite against the demo's own mock. */
const BASE = (env.HOOPER_INTEGRATION_BASE ?? `${env.HOOPER_API_BASE_URL || "https://zeus.hooper.gg"}/v1`).replace(/\/+$/, "");
const KEY = env.HOOPER_API_KEY ?? "";
const SUBMIT = env.HOOPER_INTEGRATION_SUBMIT === "1";
/**
 * A short public clip (MDN's CC0 sample): it passes the submit checks, and a
 * real job is over fast. Google's old gtv-videos-bucket samples now answer 403.
 */
const VIDEO_URL = env.HOOPER_INTEGRATION_VIDEO_URL ?? "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4";
const IMAGE_URL = env.HOOPER_INTEGRATION_IMAGE_URL ?? "https://www.gstatic.com/webp/gallery3/1.png";
const RUN = randomUUID().slice(0, 8);
const configured = Boolean(env.HOOPER_INTEGRATION_BASE || KEY);
/** This app's proxy adds the key on its own server, so "no key" can't be tested through it. */
const VIA_PROXY = BASE.endsWith("/api/hooper");

/** A 1×1 transparent PNG. */
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);
/** Placeholder video bytes: the submit only checks they landed. Its hold is a cent. */
const TINY_VIDEO = new Uint8Array(4096);

type Response<T = any> = { status: number; body: T; headers: Headers };

async function api<T = any>(
  method: "GET" | "POST" | "DELETE",
  path: string,
  options: { body?: unknown; key?: string; anonymous?: boolean } = {},
): Promise<Response<T>> {
  const headers: Record<string, string> = { "User-Agent": `${USER_AGENT} integration` };
  if (!options.anonymous) headers.Authorization = `Bearer ${KEY}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.key) headers["Idempotency-Key"] = options.key;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* a gateway error page */
  }
  return { status: response.status, body: body as T, headers: response.headers };
}

function expectRefused(response: Response, status: number, param: string, code?: string) {
  expect(response.status, JSON.stringify(response.body)).toBe(status);
  expect(response.body?.error?.param).toBe(param);
  if (code) expect(response.body.error.code).toBe(code);
}

const balance = async () => (await api<Balance>("GET", "/balance")).body;

/** Create an upload and, unless told not to, PUT the bytes to it. */
async function upload(contentType: string, bytes: Uint8Array, put = true): Promise<string> {
  const created = await api<Upload>("POST", "/uploads", {
    body: { content_type: contentType, size: bytes.byteLength },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  if (put) {
    const stored = await fetch(new URL(created.body.upload_url, BASE), {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: bytes,
    });
    expect(stored.ok, `PUT answered ${stored.status}`).toBe(true);
  }
  return created.body.id;
}

const urlSession = (extra: Record<string, unknown> = {}) => ({
  source: { url: VIDEO_URL },
  metadata: { integration: RUN },
  ...extra,
});

describe.runIf(configured).sequential(`Hooper /v1 at ${BASE}`, () => {
  let start: Balance;

  beforeAll(async () => {
    const response = await api<Balance>("GET", "/balance");
    expect(response.status, `GET /balance: ${JSON.stringify(response.body)}`).toBe(200);
    start = response.body;
  });

  it("serves /pricing and /stats without a key", async () => {
    const pricing = await api<Pricing>("GET", "/pricing", { anonymous: true });
    expect(pricing.status, JSON.stringify(pricing.body)).toBe(200);
    expect(pricing.body).toMatchObject({ object: "pricing", currency: "usd" });
    for (const field of ["rate_cents_per_hour", "pro_rate_cents_per_hour", "trial_credit_cents"] as const) {
      expect(Number.isInteger(pricing.body[field]), field).toBe(true);
    }
    expect(pricing.body.rates.map((tier) => `${tier.resolution}_${tier.fps}`)).toEqual([
      "1080p_30",
      "1080p_60",
      "2k_30",
      "2k_60",
    ]);

    const stats = await api<Stats>("GET", "/stats", { anonymous: true });
    expect(stats.status).toBe(200);
    expect(Number.isInteger(stats.body.shots) && Number.isInteger(stats.body.games)).toBe(true);
  });

  it.skipIf(VIA_PROXY)("refuses everything else without a key", async () => {
    const response = await api("GET", "/balance", { anonymous: true });
    expect(response.status).toBe(401);
  });

  it("reads the balance in whole cents", () => {
    expect(start).toMatchObject({ object: "balance", currency: "usd" });
    for (const field of ["available_cents", "held_cents", "credit_cents", "rate_cents_per_hour"] as const) {
      expect(Number.isInteger(start[field]), field).toBe(true);
    }
    expect(start.available_cents).toBe(start.credit_cents - start.held_cents);
    expect(Number.isInteger(start.pro_rate_cents_per_hour)).toBe(true);
  });

  it("lists your organization's own group among the linked ones", async () => {
    const groups = await api<ListEnvelope<Group>>("GET", "/groups?linked=true&limit=100");
    expect(groups.status).toBe(200);
    expect(groups.body.data.filter((g) => g.default)).toHaveLength(1);
    const own = groups.body.data.find((g) => g.default)!;
    expectRefused(await api("DELETE", `/groups/${own.id}`), 409, "id", "group_is_default");
  });

  it("answers 404 for a session or shot that isn't yours", async () => {
    expect((await api("GET", "/sessions/sess_0")).status).toBe(404);
    expect((await api("DELETE", "/sessions/sess_0")).status).toBe(404);
    const correction = await api("POST", "/sessions/sess_0/shots/shot_0/corrections", {
      body: { type: "confirmed", verified_at: 1 },
    });
    expect(correction.status).toBe(404);
  });

  describe("image uploads", () => {
    it("accepts a PNG, JPEG or WebP and lands its bytes", async () => {
      expect(await upload("image/png", PNG)).toMatch(/^up_[0-9a-zA-Z]+$/);
    });

    it("refuses a type it can't read", async () => {
      const response = await api("POST", "/uploads", { body: { content_type: "image/gif", size: 100 } });
      expectRefused(response, 400, "content_type");
    });

    it("refuses an image over 5 MB", async () => {
      const response = await api("POST", "/uploads", {
        body: { content_type: "image/png", size: 5 * 1024 * 1024 + 1 },
      });
      expectRefused(response, 400, "size");
    });
  });

  describe("refused at submit, before any hold", () => {
    it("checks options by value, case-sensitively", async () => {
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ options: { camera_setup: "STATIONARY" } }) }),
        400, "options.camera_setup", "parameter_invalid",
      );
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ options: { jerseys: "sometimes" } }) }),
        400, "options.jerseys", "parameter_invalid",
      );
    });

    it("takes jerseys or the deprecated has_jerseys, not both", async () => {
      const response = await api("POST", "/sessions", {
        body: urlSession({ options: { jerseys: "enabled", has_jerseys: true } }),
      });
      expectRefused(response, 400, "options", "parameter_invalid");
    });

    it("refuses an empty rosters object, or one with no known side", async () => {
      expectRefused(await api("POST", "/sessions", { body: urlSession({ rosters: {} }) }), 400, "rosters");
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ rosters: { home: { players: [{ jersey: "1" }] } } }) }),
        400, "rosters",
      );
    });

    it("refuses two teammates with one number, 7 and 07 included", async () => {
      const response = await api("POST", "/sessions", {
        body: urlSession({ rosters: { recording: { players: [{ jersey: "7" }, { jersey: "07" }] } } }),
      });
      expectRefused(response, 400, "rosters.recording.players", "parameter_invalid");
    });

    it("refuses a jersey that isn't 1 to 3 digits, and a roster over 200 players", async () => {
      expectRefused(
        await api("POST", "/sessions", {
          body: urlSession({ rosters: { opponent: { players: [{ jersey: "5A" }] } } }),
        }),
        400, "rosters.opponent.players.0.jersey",
      );
      const players = Array.from({ length: 201 }, (_, i) => ({ jersey: String(i) }));
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ rosters: { recording: { players } } }) }),
        400, "rosters.recording.players",
      );
    });

    it("refuses rosters when jersey numbers won't be read", async () => {
      for (const options of [{ jerseys: "disabled" }, { has_jerseys: false }]) {
        const response = await api("POST", "/sessions", {
          body: urlSession({ rosters: EXAMPLE_ROSTERS, options }),
        });
        expectRefused(response, 400, "options.jerseys", "invalid_request");
      }
    });

    it("refuses a side named by both its roster and the option", async () => {
      const response = await api("POST", "/sessions", {
        body: urlSession({ rosters: EXAMPLE_ROSTERS, options: { recording_team_name: "Acme" } }),
      });
      expectRefused(response, 400, "options.recording_team_name", "invalid_request");
    });

    it("refuses a branding image sent as both a URL and an upload, or as neither", async () => {
      expectRefused(
        await api("POST", "/sessions", {
          body: urlSession({ branding: { logo: { url: IMAGE_URL, upload_id: "up_abc123" } } }),
        }),
        400, "branding.logo",
      );
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ branding: { cover: {} } }) }),
        400, "branding.cover",
      );
    });

    it("refuses a branding URL that isn't public https", async () => {
      expectRefused(
        await api("POST", "/sessions", {
          body: urlSession({ branding: { cover: { url: "http://cdn.example.com/cover.jpg" } } }),
        }),
        400, "branding.cover.url",
      );
      expectRefused(
        await api("POST", "/sessions", {
          body: urlSession({ branding: { logo: { url: "https://localhost/logo.png" } } }),
        }),
        400, "branding.logo.url",
      );
    });

    it("refuses a branding upload that never finished, or wasn't an image upload", async () => {
      const unfinished = await upload("image/png", PNG, false);
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ branding: { logo: { upload_id: unfinished } } }) }),
        409, "branding.logo.upload_id", "upload_incomplete",
      );
      const video = await upload("video/mp4", TINY_VIDEO, false);
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ branding: { cover: { upload_id: video } } }) }),
        409, "branding.cover.upload_id", "upload_incomplete",
      );
    });

    it("refuses a branding upload whose bytes aren't an image, whatever its type said", async () => {
      const html = await upload("image/png", new TextEncoder().encode("<html><body>not a logo</body></html>"));
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ branding: { logo: { upload_id: html } } }) }),
        400, "branding.logo.upload_id", "image_invalid",
      );
    });

    it("checks fps, bitrate, region and model by value", async () => {
      const cases = [
        [{ fps: 24 }, "fps"],
        [{ bitrate: "high" }, "bitrate"],
        [{ region: "eu" }, "region"],
        [{ options: { model: "turbo" } }, "options.model"],
      ] as const;
      for (const [extra, param] of cases) {
        expectRefused(await api("POST", "/sessions", { body: urlSession(extra) }), 400, param, "parameter_invalid");
      }
    });

    it("refuses a link that opens a web page", async () => {
      const response = await api("POST", "/sessions", {
        body: urlSession({ source: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" } }),
      });
      expectRefused(response, 400, "source.url", "source_not_video");
    });

    it("refuses what parts can't do", async () => {
      const two = [{ url: VIDEO_URL }, { url: `${VIDEO_URL}?part=2` }];
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ source: { parts: [two[0]] } }) }),
        400, "source.parts", "parameter_invalid",
      );
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ source: { parts: two }, fps: 60 }) }),
        400, "fps", "parameter_invalid",
      );
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ source: { parts: two }, bitrate: "original" }) }),
        400, "bitrate", "parameter_invalid",
      );
      expectRefused(
        await api("POST", "/sessions", { body: urlSession({ source: { parts: [two[0], two[0]] } }) }),
        400, "source.parts.1", "invalid_request",
      );
    });

    it("held nothing for any of them", async () => {
      expect((await balance()).held_cents).toBe(start.held_cents);
    });
  });

  describe.runIf(SUBMIT)("submitting", () => {
    let logo: string;
    let session: Session;
    const key = `integration-${RUN}`;

    const fullBody = (source: unknown) => ({
      source,
      metadata: { integration: RUN, external_match_id: `qa-${RUN}` },
      options: { session_type: "5v5", session_mode: "game", camera_setup: "stationary", jerseys: "enabled" },
      branding: { cover: { url: IMAGE_URL }, logo: { upload_id: logo } },
      rosters: EXAMPLE_ROSTERS,
    });
    let fullSource: unknown;

    it("creates a session with rosters, branding and jerseys", async () => {
      logo = await upload("image/png", PNG);
      fullSource = { type: "upload", upload_id: await upload("video/mp4", TINY_VIDEO) };
      const before = await balance();
      const quote = quoteHold({
        estimatedSeconds: uploadHoldSeconds(TINY_VIDEO.byteLength),
        rateCentsPerHour: before.rate_cents_per_hour,
        availableCents: before.available_cents,
      });
      expect(quote.ok, "the account needs credit for this step").toBe(true);

      // `duration_seconds` was removed; an old client that still sends it is ignored.
      const response = await api<Session>("POST", "/sessions", {
        key,
        body: { ...fullBody(fullSource), duration_seconds: 1 },
      });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      session = response.body;

      expect(session).toMatchObject({
        object: "session",
        status: "queued",
        duration_seconds: null,
        error: null,
        metadata: { integration: RUN, external_match_id: `qa-${RUN}` },
        branding: { cover: true, logo: true },
        teams: {
          recording: { name: "Acme Varsity", metadata: { team_id: "lg-t-12" } },
          opponent: { name: "North High", metadata: { team_id: "lg-t-07" } },
        },
      });
      // The defaults, echoed: 30 fps, the original bitrate, no region, no model until processed.
      expect(session).toMatchObject({ fps: 30, bitrate: "original", region: null, model: null, dead_time: [] });
      for (const list of ["highlights", "shots", "players"] as const) {
        expect(session[list], list).toMatchObject({ object: "list", data: [], has_more: false });
        expect(session[list].url).toBe(`/v1/sessions/${session.id}/${list}`);
      }

      // The hold is the demo's own math, to the cent.
      if (!quote.ok) return;
      expect(response.headers.get("x-hooper-cost-cents")).toBe(String(quote.cents));
      expect(session.cost_cents).toBe(quote.cents);
      expect((await balance()).held_cents).toBe(before.held_cents + quote.cents);
    });

    it("reads it back the same, with its hold on the meter", async () => {
      const read = await api<Session>("GET", `/sessions/${session.id}`);
      expect(read.status).toBe(200);
      expect(read.body).toMatchObject({ teams: session.teams, branding: session.branding, metadata: session.metadata });

      const players = await api<ListEnvelope<unknown>>("GET", `/sessions/${session.id}/players`);
      expect(players.body).toMatchObject({ object: "list", data: [] });

      const usage = await api<ListEnvelope<UsageEvent>>("GET", "/usage?status=held&limit=100");
      const event = usage.body.data.find((u) => u.session === session.id);
      expect(event).toMatchObject({ status: "held", cost_cents: session.cost_cents });
    });

    it("replays the same key and body, even with duration_seconds changed", async () => {
      for (const duration_seconds of [1, 5412]) {
        const replay = await api<Session>("POST", "/sessions", {
          key,
          body: { ...fullBody(fullSource), duration_seconds },
        });
        expect(replay.status).toBe(201);
        expect(replay.headers.get("idempotent-replayed")).toBe("true");
        expect(replay.body.id).toBe(session.id);
      }
    });

    it("refuses the same key with a different body", async () => {
      const response = await api("POST", "/sessions", {
        key,
        body: { ...fullBody(fullSource), metadata: { integration: RUN, changed: "1" } },
      });
      expectRefused(response, 400, "Idempotency-Key", "idempotency_key_reused");
    });

    it("reuses an image upload, accepts has_jerseys, and names unnamed sides by default", async () => {
      const response = await api<Session>("POST", "/sessions", {
        body: {
          source: { type: "upload", upload_id: await upload("video/mp4", TINY_VIDEO) },
          metadata: { integration: RUN },
          options: { recording_team_name: "Acme", has_jerseys: true },
          branding: { logo: { upload_id: logo } },
        },
      });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.body).toMatchObject({
        branding: { cover: false, logo: true },
        teams: { recording: { name: "Acme", metadata: {} }, opponent: { name: "Team 2", metadata: {} } },
      });
    });

    it("holds 2 hours for a URL, capped at the balance — never its Content-Length", async () => {
      const before = await balance();
      const quote = quoteHold({
        estimatedSeconds: DEFAULT_HOLD_SECONDS,
        rateCentsPerHour: before.rate_cents_per_hour,
        availableCents: before.available_cents,
      });
      expect(quote.ok, "the account needs credit for this step").toBe(true);
      if (!quote.ok) return;
      const response = await api<Session>("POST", "/sessions", { body: urlSession() });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.body.cost_cents).toBe(quote.cents);
      expect(Number(response.headers.get("x-hooper-balance-cents"))).toBe(before.available_cents - quote.cents);
    });

    it("won't delete a session that is still running", async () => {
      expectRefused(await api("DELETE", `/sessions/${session.id}`), 409, "id", "session_not_deletable");
    });

    it("creates a group once per Idempotency-Key, then deletes it", async () => {
      const body = { name: `Integration ${RUN}`, type: "team", metadata: { integration: RUN } };
      const first = await api<Group>("POST", "/groups", { key: `group-${RUN}`, body });
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      const again = await api<Group>("POST", "/groups", { key: `group-${RUN}`, body });
      expect(again.headers.get("idempotent-replayed")).toBe("true");
      expect(again.body.id).toBe(first.body.id);
      expect((await api("DELETE", `/groups/${first.body.id}`)).status).toBe(200);
    });

    it("refuses with 402 only once nothing is available, naming what's reserved", async (context) => {
      let current = await balance();
      const oneHold = costCentsFor(DEFAULT_HOLD_SECONDS, current.rate_cents_per_hour);
      // Draining a funded account would take too many holds; a trial-sized one takes one or two.
      if (current.available_cents > 2 * oneHold) context.skip();
      for (let i = 0; i < 2 && current.available_cents > 0; i += 1) {
        expect((await api("POST", "/sessions", { body: urlSession() })).status).toBe(201);
        current = await balance();
      }
      expect(current.available_cents).toBe(0);

      const refused = await api("POST", "/sessions", { body: urlSession() });
      expect(refused.status).toBe(402);
      expect(refused.body.error).toMatchObject({
        type: "insufficient_credits",
        code: "insufficient_credits",
        needed_cents: oneHold,
        available_cents: 0,
        held_cents: current.held_cents,
      });
      expect(refused.body.error.message).toMatch(/reserved/);
    });
  });
});

describe.runIf(!configured)("Hooper /v1", () => {
  it.skip("needs HOOPER_API_BASE_URL and HOOPER_API_KEY in .env.local, or HOOPER_INTEGRATION_BASE", () => {});
});
