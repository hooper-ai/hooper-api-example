# Integration suite

`api.integration.test.ts` calls an API over plain HTTP and checks it behaves
as [developer.hooper.gg](https://developer.hooper.gg) documents: the public
endpoints, rosters, branding, the analysis options, several-video sources,
groups, shot corrections, deletes, and holds that are capped at the balance.
Every refusal is also checked to have held no credit.

Point it at the Hooper API to check your key and account, or at this app's
mock to check the mock still answers as the API does (CI does the latter on
every pull request).

```bash
yarn test:integration                                # the API: refusals only, no session created
HOOPER_INTEGRATION_SUBMIT=1 yarn test:integration    # also submits sessions

# This app's mock: start it with `yarn dev` (HOOPER_MOCK=1), then
HOOPER_INTEGRATION_BASE=http://localhost:3001/api/hooper HOOPER_INTEGRATION_SUBMIT=1 yarn test:integration
```

It reads `.env.local` like the app does. Variables set in the shell win.

| Variable | Default | |
|---|---|---|
| `HOOPER_API_KEY` | | Needed unless `HOOPER_INTEGRATION_BASE` points at the mock. |
| `HOOPER_INTEGRATION_SUBMIT` | off | `1` adds the steps that create sessions and a group. |
| `HOOPER_INTEGRATION_BASE` | `$HOOPER_API_BASE_URL/v1`, else `https://zeus.hooper.gg/v1` | The `/v1` root. |
| `HOOPER_INTEGRATION_VIDEO_URL` | a 5-second public CC0 clip | The URL source the submit steps use. |
| `HOOPER_INTEGRATION_IMAGE_URL` | a public PNG | The branding cover URL. |

## What it creates

- **Without `HOOPER_INTEGRATION_SUBMIT`:** a few image and video uploads of a
  few KB each, which cost nothing. Every submit it makes is refused, and a
  step checks that none of them held credit.
- **With it:** about five sessions, tagged `metadata.integration=<run id>`,
  and one group, which it deletes at the end. Two sessions use a 4 KB
  placeholder video (a 1¢ hold each), and the others the URL clip. Against
  the API each one is a real job: the placeholder ones fail, and failed jobs
  cost nothing, but the URL clip may be processed and charged a few cents.
  The group shows up in the Hooper app until it's deleted.

## The 402 step

It runs only when the account is small enough to drain in two holds, which
in practice means an account with just its free trial. It submits URL
sessions until nothing is available, then expects `402 insufficient_credits`
with `held_cents`. On a funded account it skips.
