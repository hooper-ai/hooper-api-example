# Hooper API example

A working integration with the [Hooper API](https://developer.hooper.gg): send
a basketball game video, get back highlights, shots and box scores for every
player, and send your reviewers' corrections back. Every page makes real calls
and shows the exact HTTP behind them in a **Wire** panel, with a curl you can
paste.

It runs in two modes:

- **Mock** (the default): every response comes from fixtures that answer as
  the API does. No key, no network, no credit. Jobs finish in about 20 seconds.
- **Live**: the same pages, calling `https://zeus.hooper.gg` with your key.

[![CI](https://github.com/hooper-ai/hooper-api-example/actions/workflows/ci.yml/badge.svg)](https://github.com/hooper-ai/hooper-api-example/actions/workflows/ci.yml)

## Quickstart

You need Node 20.19 or later and Yarn 1.

```bash
git clone https://github.com/hooper-ai/hooper-api-example.git
cd hooper-api-example
cp .env.example .env.local
yarn install
yarn dev
```

Open http://localhost:3001. You're in mock mode: submit a video on **Submit**,
then watch it finish on **Sessions**.

### Calling the real API

1. Get an API key (`hk_prod_…`) from your Hooper contact.
2. In `.env.local`, set `HOOPER_API_KEY` to it and `HOOPER_MOCK=0`.
3. Restart `yarn dev`. The **Setup** page shows your balance if the key works.

Every account starts with free credit, and you're charged per second of
video, so a short clip costs a few cents. A session that fails costs nothing.
Prices are on the [pricing page](https://www.hooper.gg/api/pricing).

## What each page shows

| Page | What it calls |
|---|---|
| **Setup** | `GET /v1/balance`, and the public `GET /v1/pricing` and `GET /v1/stats` (no key). |
| **Submit** | `POST /v1/uploads`, the chunked upload, and `POST /v1/sessions` with an `Idempotency-Key`. Three kinds of source: your own file, a link (a URL or a Veo match), or several videos of one game (`source.parts`). Options, `model` (`flash` or `pro`), `fps`, `bitrate`, `region`, `rosters` and `branding`. The hold is worked out before you send, and the API's refusals are previewed with the same `param`. |
| **Sessions** | `GET /v1/sessions` with cursor paging. Each session: polling with backoff, players with your roster names and ids, the box score (with rebounds split, blocks, steals and turnovers on `pro`), `dead_time`, highlights, and **shots** with a confidence for each call. The buttons on a shot send shot corrections (confirm it, flip make and miss, or delete it) and the stats update. `DELETE /v1/sessions/{id}` for finished sessions. |
| **Groups** | Create (idempotent), update, link, unlink and delete the teams your sessions are sent to in the Hooper app. |
| **Webhooks** | Register an endpoint (its secret is shown once), send a test event, list `GET /v1/events`, and see every delivery your receiver got, with its signature verdict. **Replay here** re-sends a past event to your receiver. |
| **Usage** | `GET /v1/usage`: one row per job (`held`, then `settled` or `voided`), in whole cents, with the region fee on its own column. |

## The files worth copying

| File | What it does |
|---|---|
| [`lib/hooper/verify.ts`](lib/hooper/verify.ts) | Webhook signature verification: HMAC-SHA256, constant-time compare, timestamp tolerance. Tested against signatures computed in Python. |
| [`app/api/webhooks/hooper/route.ts`](app/api/webhooks/hooper/route.ts) | The webhook receiver. Reads the raw body, verifies it, answers fast. |
| [`lib/hooper/client.ts`](lib/hooper/client.ts) | A typed server-side client: auth, `Idempotency-Key`, retries that honour `Retry-After`, the `Request-Id`. |
| [`lib/hooper/upload.ts`](lib/hooper/upload.ts) | Chunked, resumable upload from the browser straight to storage. |
| [`examples/node/upload-and-submit.mjs`](examples/node/upload-and-submit.mjs) | The whole flow from a Node script with no dependencies: chunked upload from disk that resumes after a crash, idempotent submit, polling. |
| [`lib/hooper/cost.ts`](lib/hooper/cost.ts) | What a submit holds, in integer cents, as the API computes it. |
| [`lib/hooper/types.ts`](lib/hooper/types.ts) | Every request and response shape. |

The API key never reaches the browser. Pages call this app's own proxy
(`app/api/hooper/[...path]`), which adds the key on the server and forwards
only the endpoints in [`lib/hooper/routes.ts`](lib/hooper/routes.ts). Your
integration doesn't need a generic proxy: expose the few actions your product
needs, and call the client from them.

## Configuration

Everything is read from `.env.local` by [`lib/env.ts`](lib/env.ts), which
checks it at startup and says what's wrong.

| Variable | Required | |
|---|---|---|
| `HOOPER_MOCK` | | `1` runs on fixtures. `.env.example` ships with `1`. |
| `HOOPER_API_KEY` | when `HOOPER_MOCK=0` | Your `hk_prod_` key. Server-side only. |
| `HOOPER_API_BASE_URL` | | Defaults to `https://zeus.hooper.gg`. |
| `HOOPER_GROUP` | | A `grp_` id to send sessions to by default. |
| `HOOPER_WEBHOOK_URL` | | Your receiver's public URL, pre-filled on **Webhooks**. |
| `HOOPER_WEBHOOK_SECRET` | to receive webhooks | The `hws_prod_` secret returned when you registered the endpoint. |
| `DEMO_BASIC_AUTH` | when deployed with a live key | `user:password` for the whole app, except the webhook receiver. |

## Receiving webhooks locally

Hooper only delivers to a public `https` URL, so on your laptop you need a
tunnel:

```bash
ngrok http 3001
# or: cloudflared tunnel --url http://localhost:3001
```

1. On **Webhooks**, register `https://<your-tunnel>/api/webhooks/hooper`.
2. Copy the secret it shows (only this once) into `HOOPER_WEBHOOK_SECRET` in
   `.env.local`, and restart.
3. Click **Send test event**, or submit a video. Deliveries appear on the
   same page with their verdict.

No tunnel? **Replay here** fetches a past event with `GET /v1/events/{id}`,
signs it with your secret and posts it to your receiver, so you can work on
your handler without one.

## Deploying

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fhooper-ai%2Fhooper-api-example&env=HOOPER_API_KEY,DEMO_BASIC_AUTH&envDescription=Your%20Hooper%20API%20key%2C%20and%20a%20user%3Apassword%20that%20protects%20the%20app&envLink=https%3A%2F%2Fgithub.com%2Fhooper-ai%2Fhooper-api-example%23configuration&project-name=hooper-api-example)

The button asks for your key and a `user:password`. This app spends your
credit for whoever can load it, so a deployment with a live key must set
`DEMO_BASIC_AUTH`; on Vercel it refuses to start without one. To deploy a
public copy on fixtures instead, set only `HOOPER_MOCK=1`.

Two things to know about a serverless deployment. The mock keeps its state
in memory, so a cold start forgets the sessions you made. The **Webhooks**
page's delivery log is also in memory, and shows only what the instance that
served the page received.

## Before you go to production

- [ ] The key lives in your server's secret store, never in a client or a repository.
- [ ] Every `POST /v1/sessions` sends an `Idempotency-Key` (your own game id), and a timeout or `5xx` is retried with the same key.
- [ ] Your webhook receiver verifies the signature on the raw body, rejects stale timestamps, answers within a few seconds, and treats a repeated event id as already handled.
- [ ] You store session ids, not media URLs. The links are signed and expire in 7 to 14 days; read the session again for fresh ones.
- [ ] You stay under 60 requests a minute per key: webhooks instead of polling, or polling with backoff.
- [ ] You handle `402 insufficient_credits` (top up, then resubmit the same upload) and show `error.code` when a session fails.
- [ ] You log the `Request-Id` header of every response, so support can find a request.

## Troubleshooting

| You see | What it means |
|---|---|
| `401 invalid_api_key` | The key is wrong or revoked. Check `HOOPER_API_KEY` for spaces or a missing character. |
| `401 wrong_environment` | The key isn't a production key. Ask for an `hk_prod_` key. |
| `402 insufficient_credits` | Nothing is available. Open holds count against your balance until their jobs finish; see **Usage**. |
| `409 upload_incomplete` | The submit came before the upload finished. Finish the PUT and submit again. |
| `400 source_not_video` | The link opens a web page (YouTube, a Drive or Dropbox share page). Send a direct link to the file, or upload it. |
| `400 video_too_large` | Over 10 GB (20 GB with `fps: 60`) or above 2K. |
| `400 idempotency_key_reused` | The same key with a different body. Use a new key for a different request. |
| `429 rate_limit_exceeded` | Over 60 requests a minute. Wait for `Retry-After`. |
| `404 route_not_proxied` | This app's proxy doesn't forward that endpoint. It's not an API error. |
| A browser upload ends in a network error | The upload was created without the page's `Origin` header. This app sends it; your server must too. See [Uploads](https://developer.hooper.gg/uploads). |
| Deliveries show `no_secret` | `HOOPER_WEBHOOK_SECRET` isn't set. The receiver answers `500` so Hooper retries; set it and restart. |
| Deliveries show `mismatch` | The secret is for another endpoint, or the body was re-serialized before verifying. |
| Deliveries show `stale` | The signature is over 5 minutes old: your clock is off, or it's an old request being replayed. |

Every error is documented in [Errors](https://developer.hooper.gg/errors).

## Tests

```bash
yarn typecheck
yarn test
yarn check:public   # nothing private in the files; see CONTRIBUTING.md
```

They run with no key or network. The integration suite calls an API over
HTTP and checks it does what the docs say. Run it against this app's mock to
keep the mock honest, or against the real API with your key:

```bash
yarn test:integration                                     # the API in .env.local; refusals only, no credit spent
HOOPER_INTEGRATION_BASE=http://localhost:3001/api/hooper \
  HOOPER_INTEGRATION_SUBMIT=1 yarn test:integration       # the mock, with yarn dev running
```

See [tests/integration/README.md](tests/integration/README.md).

## Getting help

- API reference and guides: https://developer.hooper.gg
- Using the API from Claude, Cursor or another AI assistant: [MCP server](https://developer.hooper.gg/mcp-server)
- Questions about your account or a session: support@hooper.gg, with the `Request-Id` of the response
- A bug in this sample: [open an issue](https://github.com/hooper-ai/hooper-api-example/issues/new/choose)
- A security problem: see [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE)
