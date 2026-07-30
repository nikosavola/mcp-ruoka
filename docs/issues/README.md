# Improvement plan

Draft GitHub issues for mcp-ruoka, written against `ef37b32` (`main`). Not filed on
GitHub; these are local planning documents.

## Baseline

`bun run typecheck` and `bunx biome check .` both pass on `main`. Nothing here is fixing
existing breakage. These are design, robustness, and infrastructure gaps.

## Confidence tiers

Each issue states its status. The distinction matters when deciding what to trust:

- **Reproduced** - a failing case was executed locally. Only #1.
- **Read from code** - derived from the source with high confidence, but not executed.
  Most issues.
- **Suspected** - reasoned about but not exercised. Only #4, which asks for a failing
  test before any fix.

## Priority order

Suggested sequence. #1 first because it is a live security bug; #8 and #9 early because
several other issues want a test harness and a green gate to land against.

| # | Issue | Area | Priority | Status |
| --- | --- | --- | --- | --- |
| 1 | [Unauthenticated 500 and source leak](01-unauthenticated-500-and-source-leak.md) | safety | critical | reproduced |
| 8 | [Add CI workflow](08-add-ci-workflow.md) | devops | high | confirmed |
| 9 | [Add test suite](09-add-test-suite.md) | testing | high | confirmed |
| 11 | [Dockerfile hardening](11-dockerfile-hardening.md) | devops | high | read |
| 10 | [Publish image to ghcr.io](10-publish-image-to-ghcr.md) | devops | high | read |
| 6 | [Chromium flags for low-memory containers](06-chromium-flags-for-low-memory-containers.md) | stability | high | read |
| 5 | [Graceful shutdown](05-graceful-shutdown.md) | stability | high | read |
| 4 | [Browser session concurrency races](04-browser-session-concurrency-races.md) | stability | high | suspected |
| 2 | [OAuth redirect_uri allowlist](02-oauth-redirect-uri-allowlist.md) | safety | medium | read |
| 3 | [Hardcoded K-Ruoka build number](03-hardcoded-k-ruoka-build-number.md) | safety | medium | read |
| 12 | [Store caching and TTL](12-store-caching-and-ttl.md) | performance | medium | read |
| 14 | [Health endpoint](14-health-endpoint.md) | devops | medium | read |
| 7 | [S-Kaupat pagination truncation](07-s-kaupat-store-pagination-truncation.md) | stability | low | read |
| 13 | [Dependency automation and stealth risk](13-dependency-automation-and-stealth-risk.md) | devops | low | read |
| 15 | [Packaging and version drift](15-packaging-and-version-drift.md) | maintenance | low | read |

## By area

**Safety**: #1, #2, #3
**Stability**: #4, #5, #6, #7
**DevOps**: #8, #10, #11, #13, #14
**Performance**: #6, #12
**Testing and maintenance**: #9, #15

## Dependencies between issues

```
#8  (CI)              blocks  #9  (tests add the `bun test` step)
#9  (tests)           blocks  #4 (needs a test harness), #1 and #2 (verification tests)
#11 (Dockerfile)      blocks  #10 (publish image), #14 (adds HEALTHCHECK to it)
#7  (partial results) blocks  #12 (do not cache a partial result)
```

Two ordering constraints worth calling out:

- #8 must not include a `bun test` step. With zero test files `bun test` exits non-zero,
  so the step lands with #9.
- #11 should land before or with #10, otherwise the first published image runs as root
  with `NODE_ENV` unset, which is the #1 leak in a distributable artifact.

## Themes

A few observations that cut across individual issues.

**Cloudflare state is the crown jewel and is treated as disposable.** The K-Ruoka path
depends on clearance cookies in `.browser-data`. Three separate code paths wipe that
directory wholesale: `launch` retry, `resetSession`, and every `isBrowserDead`
classification. Since re-solving the challenge is the slowest and least reliable operation
in the system, wiping should be a last resort rather than the standard recovery. #3, #4,
and #6 each reduce how often it happens; a dedicated follow-up could make the reset
granular.

**Error classification is coarse.** Any unparseable response body becomes `_blocked`, and
browser liveness is inferred from substring matches on error messages. Both turn specific
upstream failures into a generic expensive recovery, and both make logs point away from
the real cause.

**Single-flight is missing in four places.** `resetSession`, the S-Kaupat hash cache, the
Alko session bootstrap, and the store caches all need the same concurrency primitive that
`launchPromise` and `initPromise` already implement locally. One shared helper would
retire #4 and part of #12 together, and is probably worth doing first as groundwork.

**No test coverage on the two areas where bugs are silent.** `auth.ts` is pure and fully
testable, and #1 is a bug in it that a trivial test would have caught. The response
mappers are equally pure. #9 targets exactly these.
