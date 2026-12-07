# Security

## Reporting a problem

If you find a vulnerability in this sample or in the Hooper API, please don't
open a public issue. Report it privately, either with GitHub's **Report a
vulnerability** button on this repository's Security tab, or by email to
support@hooper.gg with "Security" in the subject.

Tell us what you found and how to reproduce it.

## If you leaked a key

An API key (`hk_prod_…`) or webhook secret (`hws_prod_…`) that reached a
commit, a log or a screenshot should be treated as public. Email
support@hooper.gg to have the key revoked and a new one issued, and delete the
webhook endpoint and register it again to get a new secret.

## Running this app safely

- The API key stays on the server (`lib/env.ts`); the browser talks to a proxy
  that forwards only the documented `/v1` endpoints (`lib/hooper/routes.ts`).
- That proxy spends your credit for whoever can load the page. A deployment
  with a live key must set `DEMO_BASIC_AUTH`, and on Vercel the app refuses to
  start without it.
- Never commit `.env.local`. It is in `.gitignore`.

## Keeping secrets out of this repository

This repository is public. `scripts/check-public.mjs` fails on anything that
looks like a credential, a personal email address or a private host, in the
files and in every commit message. CI runs it on every push and pull request,
and `yarn hooks` runs it before each of your commits. GitHub secret scanning
with push protection is on as well. The full rules are in
[AGENTS.md](AGENTS.md#this-repository-is-public-read-this-first).
