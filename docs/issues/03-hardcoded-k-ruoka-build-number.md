# Hardcoded K-Ruoka build number fallback masks a broken session

Labels: `bug`, `reliability`, `priority:medium`

Status: read from code.

## Summary

`getBuildNumber` (`src/browser/session.ts:138`) falls back to the literal `"30227"`:

```ts
export function getBuildNumber(): string {
	return buildNumber ?? "30227";
}
```

`buildNumber` is null whenever navigation has not run or both extraction paths failed.
The fallback is sent as `x-k-build-number` on every product search
(`src/browser/k-ruoka.ts:131`). Once K-Ruoka rotates its release, this silently becomes
a stale header instead of a clear error.

## Why it matters

The failure is indirect. A stale build number most likely returns a 403 or an error
body, which `fetchSearchApi` classifies as a Cloudflare block, which triggers
`resetSession()` and a full browser-data wipe and relaunch (`k-ruoka.ts:189-195`). So a
header problem presents as a Cloudflare problem and costs a browser restart per request.
The logs will say "Cloudflare block on product search" and point at the wrong cause.

`resetSession()` also sets `buildNumber = null` (`session.ts:159`), so the retry after a
reset uses the hardcoded value unless navigation has re-run.

## Fix

Two parts.

Make the absence explicit rather than papered over:

```ts
export function getBuildNumber(): string | null {
	return buildNumber;
}
```

Have `fetchSearchApi` treat a null build number as "session not ready" and await
navigation instead of guessing. `getPage()` already performs navigation and sets
`buildNumber` as a side effect (`session.ts:114`), so the ordering dependency is really
"call `getPage()` and then read the build number". Making that explicit removes the need
for a fallback at all.

If a fallback is still wanted as a last resort, source it from an env var
(`K_RUOKA_BUILD_NUMBER`) so it can be corrected without a redeploy, and log at `warn`
every time it is used.

Also worth distinguishing genuine Cloudflare blocks from other non-JSON responses in
`fetchSearchApi`. Currently any unparseable body is reported as `_blocked`
(`k-ruoka.ts:139-143`), which is what makes this misdiagnose.

## Verification

Unit test on the block-classification helper: a 400 with a JSON error body is not
classified as blocked. Requires #9.
