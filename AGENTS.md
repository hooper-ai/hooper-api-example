# AGENTS.md

Notes for AI coding assistants working in this repository, or copying from it
into another codebase.

## This repository is public. Read this first.

Everything you put here is published to the internet the moment it's pushed:
files, commit messages, branch names, pull request titles and descriptions,
issue and review comments, and CI logs. Deleting it later doesn't unpublish
it, because forks, clones, caches and search engines keep copies. Treat every
push as permanent.

### Never commit, write or paste any of this

1. **Credentials.** API keys (`hk_…`), webhook secrets (`hws_…`), tokens,
   passwords, private keys, cookies, signed URLs (an `upload_url` carries its
   own authorization), service-account files, or any `.env` file other than
   `.env.example`. Use placeholders only: `hk_prod_` followed by 43 copies of
   one character, as the tests do.
2. **How Hooper runs internally.** Hostnames other than the public ones
   below, development or staging servers and their URLs, key prefixes other
   than `hk_prod_` / `hws_prod_`, cloud project, bucket, database, queue or job
   names, internal repository names, file paths or function names, admin and
   cron endpoints, dashboards, internal tickets, chat channels, and internal
   prices, customers or plans that aren't on the public pricing page.
3. **People's data.** Real customer, organization, team or player names,
   email addresses, phone numbers, session ids, video links or screenshots
   from a real account. Fixtures are invented (Acme Varsity, North High) and
   example URLs use `example.com`.
4. **Private material.** Plans, notes, transcripts, logs, or anything copied
   from a private repository or document, including code comments. When you
   port code from private source, rewrite its comments to describe the public
   behaviour and link [developer.hooper.gg](https://developer.hooper.gg).
5. **Your own identity.** Commit with your GitHub no-reply address
   (`<id>+<login>@users.noreply.github.com`), not a personal or work email.

The only Hooper names that may appear: `hooper.gg`, `www.hooper.gg`,
`zeus.hooper.gg`, `developer.hooper.gg`, `mcp.hooper.gg` and
`support@hooper.gg`.

### Before every commit and push

- Run `yarn hooks` once per clone. It installs git hooks that run
  `scripts/check-public.mjs` on what you stage and on your commit message.
  Never bypass them (`--no-verify`).
- Run `yarn check:public` and read `git diff --cached` line by line yourself.
  The check only knows patterns; you can recognise a customer's name.
- Write commit messages and pull request text as if a customer will read them.
  They will.
- CI runs the same check on every file and every commit message. It fails
  the build; never weaken a rule to make it pass. A real false positive is
  fixed by changing the rule in its own reviewed pull request.
- When unsure whether something is private, leave it out and ask a
  maintainer.

### If something private gets pushed

1. Stop. Don't push a commit that deletes it: the history still has it, and
   a second commit draws attention to it.
2. Tell a maintainer immediately, and say exactly what leaked and where.
3. Revoke credentials first: email support@hooper.gg to revoke a key, and
   delete and re-create a webhook endpoint to get a new secret. A leaked
   credential stays leaked even after the history is cleaned.
4. A maintainer then rewrites the history and asks GitHub to purge cached
   views. That's their call, not yours.

## What this is

A Next.js app that calls the Hooper basketball video API (`/v1`) and shows
every request it makes. The API reference is https://developer.hooper.gg; when
this code and the docs disagree, the docs are right.

## Commands

```bash
yarn install
yarn dev          # http://localhost:3001; mock mode unless .env.local says HOOPER_MOCK=0
yarn typecheck
yarn test         # no key or network needed
yarn check:public # nothing private in the tracked files
yarn hooks        # once per clone: the same check before every commit
```

`yarn test:integration` calls a real API; see `tests/integration/README.md`.

## Where things are

| File | What it does |
|---|---|
| `lib/hooper/client.ts` | Typed server-side client: auth, retries, `Idempotency-Key`, `User-Agent`. |
| `lib/hooper/types.ts` | Request and response shapes. |
| `lib/hooper/verify.ts` | Webhook signature verification. |
| `app/api/webhooks/hooper/route.ts` | The webhook receiver. |
| `lib/hooper/upload.ts` | Chunked, resumable upload from the browser. |
| `examples/node/upload-and-submit.mjs` | The same from Node, with no dependencies. |
| `lib/hooper/cost.ts` | What a submit holds, in integer cents. |
| `lib/hooper/source.ts`, `rosters.ts`, `branding.ts` | The submit rules, with the `param` the API sends. |
| `lib/hooper/mock.ts` | Fixture mode. Must answer as the API does. |
| `lib/env.ts` | The only place that reads configuration. |

## Rules that matter when copying this code

- Keep the API key on the server. Never send it to a browser or a mobile app.
- Verify webhooks on the raw body (`await req.text()`), never on re-serialized JSON.
- Send an `Idempotency-Key` on every `POST /v1/sessions`, `POST /v1/groups` and
  shot correction; your own game id works well.
- Money is integer cents. Never compute it in floats.
- Store session ids, not media URLs: the URLs are signed and expire in 7 to 14 days.
- Stay under 60 requests a minute per key: poll with backoff, or use webhooks.
