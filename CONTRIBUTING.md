# Contributing to CloakBin

Thanks for taking a look! PRs, bug reports, and feature ideas are all welcome.

## Setup

```bash
git clone https://github.com/Ishannaik/CloakBin.git
cd CloakBin
pnpm install
cp .env.example .env   # add your MongoDB URI
pnpm dev                # http://localhost:5173
```

## Finding something to work on

- Browse [open issues](https://github.com/Ishannaik/CloakBin/issues), especially ones labeled `good first issue`.
- Before starting, claim the issue so it's clear you're picking it up: comment on it, or claim it on [Discord](https://discord.gg/KKvtRhQvRv).
- Found a bug or have a feature idea with no issue yet? Open one first — for anything beyond a trivial fix, it saves you from building something that won't be merged.
- Questions before or during a PR are welcome on [Discord](https://discord.gg/KKvtRhQvRv).

**Security issues**: never open a public issue — use a [private security advisory](https://github.com/Ishannaik/CloakBin/security/advisories/new) instead.

## Before opening a PR

```bash
(cd cli && npm ci --ignore-scripts)  # once: the CLI is its own npm package
./check
```

`./check` is the one command that must pass before a PR, and CI runs the same script. It stops at the first failure and runs, in order: Prettier (`pnpm format:check`), ESLint (`pnpm lint`), svelte-check (`pnpm check`), type coverage (`pnpm run type-coverage`), the vitest suite (`pnpm test`), the CLI tests, `pnpm audit` and the CLI's `npm audit` (new advisories only), then shellcheck and gitleaks if you have them installed.

Fix anything it flags (`pnpm lint:fix` and `pnpm format` autofix most style issues).

## PR process

1. Fork the repo and create a feature branch off `main`.
2. Make your change, keeping it scoped to the issue you're addressing.
3. Run `./check`.
4. Open a PR using the repo's PR template and link the issue it closes.

That's it — no CLA, no separate style guide beyond what `pnpm lint`/`pnpm format` enforce.

## Releasing the CLI

The CLI in `cli/` is published to npm as `cloakbin` by `.github/workflows/publish-cli.yml`. It uses npm trusted publishing, so no npm token is stored anywhere.

1. Bump `version` in `cli/package.json` (and `cli/package-lock.json`) in a PR.
2. After it merges, tag main: `git tag cli-v<version> && git push origin cli-v<version>`.
3. The workflow checks that the tag matches the version, runs the tests and publishes.
