# No CI: add typecheck, lint and build on push and PR

Labels: `devops`, `priority:high`

Status: confirmed. There is no `.github/` directory in the repo.

## Summary

`bun run typecheck` and `bunx biome check .` both pass on `main` today (verified against
`ef37b32`). Nothing enforces that they keep passing.

## Scope

One workflow, `.github/workflows/ci.yml`:

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: 1.3.14
      - run: bun install --frozen-lockfile
      - run: bunx biome ci .
      - run: bun run typecheck
      - run: bun run build
```

## Notes

**Use `biome ci`, not `biome check --write`.** The existing `check` script in
`package.json` has `--write` and auto-fixes, which in CI would pass while leaving the
repo unformatted. `biome ci` is the non-mutating, CI-appropriate command. Keep
`bun run check` as the local developer script.

**Pin the Bun version.** The Dockerfile uses the floating `oven/bun:1-debian` tag (#11).
Pinning CI to an exact version means a Bun release cannot turn a green PR red overnight.
Keep the pin in sync with the Dockerfile base image.

**`bun install --frozen-lockfile` is the point of the step.** It fails when `bun.lock` is
out of sync with `package.json`, which is a class of breakage nothing currently catches.

**Do not add `bun test` in this issue.** There are zero test files, and `bun test` with
no tests found exits non-zero, so adding the step now creates a permanently red job. The
test step lands with #9, which must merge first.

**`bun run build` is included as a smoke check** that the bundle still builds, even though
the Dockerfile does not currently use its output (#11).

## Follow-ups, separate issues

- Docker image build and publish to ghcr.io: #10
- Dependency update automation: #13
