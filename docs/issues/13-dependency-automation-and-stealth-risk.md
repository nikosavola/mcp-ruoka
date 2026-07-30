# Dependency update automation and the playwright-extra stealth risk

Labels: `devops`, `maintenance`, `priority:low`

Status: read from `package.json`.

## Part 1: no update automation

No Renovate or Dependabot config exists. Every dependency is on a caret range, so
`bun install` without a lockfile drifts, and with the lockfile nothing updates at all
until someone does it by hand.

Add `.github/dependabot.yml`:

```yaml
version: 2
updates:
  - package-ecosystem: bun
    directory: /
    schedule:
      interval: weekly
    groups:
      dev-dependencies:
        dependency-type: development
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
  - package-ecosystem: docker
    directory: /
    schedule:
      interval: weekly
```

The `github-actions` and `docker` ecosystems only become useful once #8, #10, and #11
exist. Note Dependabot's Bun support is comparatively new; Renovate has handled `bun.lock`
longer and has better grouping. Either is fine, but this is only worth doing after #8,
since update PRs with no CI are just noise.

## Part 2: `playwright` and Chromium must move together

`bunx playwright install chromium` downloads the browser build pinned by the installed
`playwright` version. A `playwright` bump changes the browser revision, so the Docker
image and `hooks/hooks.json` both have to be rebuilt. An automated `playwright` bump that
passes typecheck can still break at runtime if the image is not rebuilt. Worth a note in
the update config or a CI check that the image builds on dependency PRs.

## Part 3: the stealth plugin is a structural risk

`src/browser/session.ts:8`:

```ts
chromium.use(StealthPlugin());
```

This is `puppeteer-extra-plugin-stealth` driven through `playwright-extra`. Two concerns:

- It is a Puppeteer plugin adapted to Playwright. It reaches into browser internals and
  its evasions target specific detection techniques, so it breaks in ways typechecking
  cannot catch. Failure mode is silent: Cloudflare starts blocking, which surfaces as the
  reset path in #3 and #4.
- Both packages are lightly maintained relative to `playwright` itself, and `playwright`
  moves fast. A `playwright` major bump can outrun `playwright-extra`.

Not proposing removal. It exists because K-Ruoka is behind Cloudflare and the plain
Playwright Chromium gets challenged. But pin `playwright`, `playwright-extra`, and
`puppeteer-extra-plugin-stealth` to exact versions rather than caret ranges, and bump
them deliberately with a manual check that a K-Ruoka search still works. Automated bumps
of these three should not be trusted on a green CI alone, because CI does not exercise
Cloudflare (#9 keeps live browser tests out of the gating path).

Add a comment in `package.json` or a line in `CLAUDE.md` recording why these three are
pinned, so a future cleanup does not helpfully widen them again.
