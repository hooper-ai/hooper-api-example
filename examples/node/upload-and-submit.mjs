#!/usr/bin/env node
/**
 * Upload a game video from disk, submit it, and wait for the result. No
 * dependencies: Node 20+ and your API key.
 *
 *   HOOPER_API_KEY=hk_prod_… node examples/node/upload-and-submit.mjs game.mp4 --match-id 2026-08-26-acme
 *
 * Options:
 *   --match-id <id>     Your own id for this game. Sent as the Idempotency-Key and
 *                       as metadata.external_match_id. Default: the file's name.
 *   --group <grp_id>    Send the session to one of your groups.
 *   --model pro         The pro model (more stats, its own rate). Default: flash.
 *   --fps 60            60 fps highlights (1.25×). The video must be 50 fps or more.
 *   --no-wait           Submit and exit, without polling for the result.
 *
 * It does what https://developer.hooper.gg/uploads recommends:
 *   - sends the file in 16 MiB chunks, so a dropped connection costs one chunk;
 *   - saves its progress next to the video (<file>.hooper-upload.json): if it
 *     is stopped at any point, run the same command again and it picks up
 *     where it left off (mid-upload within 7 days, or polling the session);
 *   - submits with an Idempotency-Key, so a retried submit never creates a
 *     second session or holds credit twice;
 *   - polls with backoff, inside the 60 requests/minute limit. In production,
 *     use a webhook instead (see the app's /webhooks page).
 *
 * Try it with no key against the app's mock (`yarn dev:mock`):
 *   HOOPER_API_BASE_URL=http://localhost:3001/api/hooper HOOPER_API_KEY=mock node examples/node/upload-and-submit.mjs game.mp4
 */
import { open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const BASE_URL = (process.env.HOOPER_API_BASE_URL || "https://zeus.hooper.gg").replace(/\/+$/, "");
const KEY = process.env.HOOPER_API_KEY;
const USER_AGENT = "hooper-api-example-node/1.0.0 (+https://github.com/hooper-ai/hooper-api-example)";
/** A multiple of 256 KiB, as Google Cloud Storage requires of every chunk but the last. */
const CHUNK_BYTES = 16 * 1024 * 1024;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "match-id": { type: "string" },
    group: { type: "string" },
    model: { type: "string" },
    fps: { type: "string" },
    "no-wait": { type: "boolean", default: false },
  },
});

const path = positionals[0];
if (!path || !KEY) {
  console.error("Usage: HOOPER_API_KEY=hk_prod_… node examples/node/upload-and-submit.mjs <video.mp4> [--match-id <id>]");
  process.exit(2);
}

// ---------------------------------------------------------------------------
// The Hooper API
// ---------------------------------------------------------------------------

class HooperError extends Error {
  constructor(status, error) {
    super(`${status} ${error?.code ?? "error"}: ${error?.message ?? "no message"}${error?.param ? ` (param: ${error.param})` : ""}`);
    this.status = status;
    this.code = error?.code;
  }
}

/**
 * One API call. Retries what is safe to retry: a 429 or 5xx, and a dropped
 * connection, but only for a GET or a POST that carries an Idempotency-Key.
 */
async function hooper(method, path, { body, idempotencyKey } = {}) {
  const retryable = method === "GET" || Boolean(idempotencyKey);
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetch(`${BASE_URL}/v1${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${KEY}`,
          "User-Agent": USER_AGENT,
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      if (!retryable || attempt >= 4) throw error;
      await sleep(backoff(attempt));
      continue;
    }
    const payload = await response.json().catch(() => null);
    if (response.ok) return { body: payload, headers: response.headers };

    const again =
      response.status === 429 ||
      response.status >= 500 ||
      payload?.error?.code === "idempotency_key_in_progress";
    if (!retryable || !again || attempt >= 4) throw new HooperError(response.status, payload?.error);
    const retryAfter = Number(response.headers.get("retry-after"));
    await sleep(retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
  }
}

const backoff = (attempt) => Math.min(30_000, 1000 * 2 ** attempt) * (0.5 + Math.random() / 2);

// ---------------------------------------------------------------------------
// The upload: create, send in chunks, resume
// ---------------------------------------------------------------------------

const stateFile = `${path}.hooper-upload.json`;

async function loadState(size) {
  try {
    const saved = JSON.parse(await readFile(stateFile, "utf8"));
    if (saved.size === size) return saved;
  } catch {
    /* none yet */
  }
  return null;
}

async function createUpload(size, contentType) {
  const { body } = await hooper("POST", "/uploads", { body: { content_type: contentType, size } });
  // Absolute on the API; relative on this app's mock.
  const state = { upload_id: body.id, upload_url: new URL(body.upload_url, BASE_URL).href, size };
  // The upload_url carries its own authorization: keep this file private.
  await writeFile(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  return state;
}

/** How many bytes storage already holds: -1 when the URL has expired. */
async function storedBytes(state) {
  const response = await fetch(state.upload_url, {
    method: "PUT",
    headers: { "Content-Length": "0", "Content-Range": `bytes */${state.size}` },
  });
  if (response.status === 200 || response.status === 201) return state.size;
  if (response.status === 404 || response.status === 410) return -1;
  if (response.status === 308) return nextByte(response);
  throw new Error(`Storage answered ${response.status} to a status check`);
}

/** After a 308, the byte to send next: N+1 from `Range: bytes=0-N`, or 0. */
function nextByte(response) {
  const range = response.headers.get("range");
  return range ? Number(range.split("-")[1]) + 1 : 0;
}

async function send(state, contentType) {
  const file = await open(path, "r");
  try {
    let offset = await storedBytes(state);
    if (offset < 0) return null; // expired: the caller starts a new upload
    if (offset > 0 && offset < state.size) console.log(`Resuming at ${percent(offset, state.size)}`);
    let failures = 0;
    while (offset < state.size) {
      const length = Math.min(CHUNK_BYTES, state.size - offset);
      const chunk = Buffer.alloc(length);
      await file.read(chunk, 0, length, offset);
      let response;
      try {
        response = await fetch(state.upload_url, {
          method: "PUT",
          headers: {
            "Content-Type": contentType,
            "Content-Range": `bytes ${offset}-${offset + length - 1}/${state.size}`,
          },
          body: chunk,
        });
      } catch {
        response = null; // a dropped connection
      }
      if (response && (response.status === 200 || response.status === 201)) {
        offset = state.size;
      } else if (response?.status === 308) {
        // Storage may keep less than was sent: continue from what it says it has.
        offset = nextByte(response);
        failures = 0;
      } else if (response && response.status !== 429 && response.status < 500) {
        if (response.status === 404 || response.status === 410) return null;
        throw new Error(`Storage refused the chunk: ${response.status} ${await response.text()}`);
      } else {
        if (++failures > 8) throw new Error("Too many failures in a row. Run the same command again to resume.");
        await sleep(backoff(failures));
        offset = await storedBytes(state);
        if (offset < 0) return null;
      }
      process.stdout.write(`\rUploading… ${percent(offset, state.size)}   `);
    }
    process.stdout.write("\n");
    return state;
  } finally {
    await file.close();
  }
}

const percent = (done, total) => `${((done / total) * 100).toFixed(1)}%`;

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const { size } = await stat(path);
const contentType = extname(path).toLowerCase() === ".mov" ? "video/quicktime" : "video/mp4";
const matchId = values["match-id"] ?? basename(path, extname(path));

let state = await loadState(size);
let session;
if (state?.session_id) {
  // Submitted on an earlier run: just wait for it.
  console.log(`Already submitted as ${state.session_id}.`);
  session = (await hooper("GET", `/sessions/${state.session_id}`)).body;
} else {
  if (state) console.log(`Found ${state.upload_id} for this file; checking what's stored.`);
  state = (state && (await send(state, contentType))) ?? null;
  if (!state) {
    state = await createUpload(size, contentType);
    console.log(`Created ${state.upload_id} (${(size / 1024 ** 2).toFixed(1)} MiB).`);
    state = await send(state, contentType);
    if (!state) throw new Error("The new upload_url expired before the file was sent.");
  }
  session = await submit(state);
}

async function submit(upload) {
  const body = {
    source: { type: "upload", upload_id: upload.upload_id },
    metadata: { external_match_id: matchId },
    ...(values.model ? { options: { model: values.model } } : {}),
    ...(values.group ? { group: values.group } : {}),
    ...(values.fps ? { fps: Number(values.fps) } : {}),
  };
  // Your own game id as the key: a retried submit can't create a second session.
  const submitted = await hooper("POST", "/sessions", { body, idempotencyKey: `match-${matchId}` });
  const created = submitted.body;
  const replayed = submitted.headers.get("idempotent-replayed") === "true";
  console.log(
    `${replayed ? "Already submitted" : "Submitted"} ${created.id}: ${created.status}, ` +
      `holding $${(Number(submitted.headers.get("x-hooper-cost-cents") ?? created.cost_cents ?? 0) / 100).toFixed(2)}.`,
  );
  // Remember the session, and forget the upload_url: the session owns the file now.
  await writeFile(stateFile, JSON.stringify({ size: upload.size, session_id: created.id }, null, 2), { mode: 0o600 });
  return created;
}

if (values["no-wait"]) process.exit(0);

let delay = 5_000;
let current = session;
while (current.status !== "processed" && current.status !== "failed") {
  await sleep(delay);
  delay = Math.min(delay * 1.5, 60_000);
  current = (await hooper("GET", `/sessions/${session.id}`)).body;
  console.log(`${new Date().toLocaleTimeString()}  ${current.status}`);
}

await rm(stateFile, { force: true });

if (current.status === "failed") {
  console.error(`Failed: ${current.error.code}${current.error.param ? ` (${current.error.param})` : ""}. ${current.error.message}`);
  console.error("A failed session is never charged.");
  process.exit(1);
}

const t = current.totals;
console.log(
  [
    `Processed ${current.id} with ${current.model}: ${Math.round(current.duration_seconds / 60)} min of video, $${(current.cost_cents / 100).toFixed(2)}.`,
    t ? `Points ${t.points} · 2PT ${t.fg_2pt_make}/${t.fg_2pt_att} · 3PT ${t.fg_3pt_make}/${t.fg_3pt_att} · FT ${t.ft_make}/${t.ft_att}` : "",
    `${current.highlights.total_count ?? current.highlights.data.length} highlights, ${current.players.total_count ?? current.players.data.length} players.`,
    `Highlight links expire in 7 to 14 days: store ${current.id}, and read the session again for fresh ones.`,
  ]
    .filter(Boolean)
    .join("\n"),
);
