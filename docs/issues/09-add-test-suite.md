# No test suite: add unit tests for pure logic and auth

Labels: `testing`, `priority:high`

Status: confirmed. No test files exist and `package.json` has no `test` script.

## Summary

The repo has zero tests. Several other issues in this set are blocked on having a test
harness, and #1 is a security bug that a two-line unit test would have caught.

## Why this is tractable despite the browser dependency

Most of the risky logic is pure and needs no network and no browser:

**Response mapping.** Each chain has a mapper over an already-parsed Zod object:

- `parseProduct` (`src/browser/k-ruoka.ts:79`)
- `mapProduct` (`src/browser/s-kaupat.ts:178`)
- `mapProduct` (`src/browser/alko.ts:156`)

These carry real edge cases worth pinning: null pricing, the Finnish decimal-comma
formatting (`toFixed(2).replace(".", ",")`), `unitPrice` when `comparisonUnit` is null,
Alko's price-per-litre division when `volume` is 0 or null, and `hierarchyPath[0]` on an
empty array.

Note the mappers are not currently exported. Export them, or move them to a
`mappers.ts` per chain.

**Auth.** `src/auth.ts` is entirely pure apart from reading env at module load:

- `createAuthCode` / `exchangeAuthCode`: PKCE S256 happy path, wrong verifier, expired
  code, code reuse (must fail the second time, since `exchangeAuthCode` deletes on read),
  mismatched `redirectUri`, mismatched `clientId`, the `MAX_AUTH_CODES` cap.
- `signJwt` / `verifyJwt`: valid token, tampered payload, tampered signature, expired
  `exp`, a token with only one dot, access token rejected as refresh and vice versa.
- The non-ASCII input cases from #1 for all four comparison functions.

The env-at-module-load pattern (`auth.ts:4-5`) makes `oauthEnabled` fixed at import
time, which is awkward to test. Either read env inside a small factory or set the vars
before import in the test file.

**Zod schemas.** Each schema can be tested against a captured real response fixture.
Recording one fixture per chain also gives an early warning when an upstream API changes
shape, which is the most likely way this project breaks.

## Out of scope for a first pass

Live browser tests against K-Ruoka, S-Kaupat, and Alko. They need network, they hit
Cloudflare, and they will be flaky in CI. If wanted later, keep them in a separate
`bun test --filter` group that does not gate PRs.

The concurrency tests in #4 need the session module's dependencies to be injectable,
which is a refactor. Track that under #4, not here.

## Scope

- Add `"test": "bun test"` to `package.json`.
- `src/**/*.test.ts` colocated with sources, per Bun convention.
- Fixtures under `src/**/__fixtures__/` with a note on when each was captured.
- Add the `bun test` step to the CI workflow from #8. #8 should merge first, then this
  issue adds the step.

## Target

Aim for meaningful coverage of `auth.ts` and the three mappers rather than a coverage
percentage. Those are the parts where a bug is silent.
