# Contributing

Thanks for helping improve the sample. Issues and pull requests are welcome.

## Before you open a pull request

```bash
yarn install
yarn hooks          # once per clone
yarn typecheck
yarn test
yarn check:public
```

None of them needs a key. `yarn hooks` makes git run `yarn check:public` on
every commit: this repository is public, and the check refuses keys, secrets,
personal email addresses and anything else that shouldn't be published (see
[AGENTS.md](AGENTS.md#this-repository-is-public-read-this-first)). CI runs it
too, on every file and commit message. Use a placeholder such as
`hk_prod_` followed by 43 `A`s wherever an example needs a key.

If you changed how a request or response is handled,
also run the integration suite against the mock (see
[tests/integration/README.md](tests/integration/README.md)), and against the
API if you have a key.

## What belongs here

- Fixes, and clearer code or explanations in the files people copy
  (`lib/hooper/*`, `app/api/webhooks/hooper/route.ts`, `examples/`).
- New API features, shown the way the rest of the app shows them: a real
  call, visible in the Wire panel, with the mock answering as the API does.

The mock (`lib/hooper/mock.ts`) has to keep matching the API. When the two
disagree, [developer.hooper.gg](https://developer.hooper.gg) is right, and the
mock is the bug.

## Questions about the API itself

Email support@hooper.gg, with the `Request-Id` header of the response if you
have one.
