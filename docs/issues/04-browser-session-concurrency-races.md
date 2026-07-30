# Suspected concurrency races in browser session and hash-cache lifecycle

Labels: `reliability`, `needs-repro`, `priority:high`

Status: **suspected**, derived from reading the code. Not reproduced. The first task is
a failing test, not a fix.

## Summary

Three shared-mutable-state paths have no serialisation. Each is reachable because
`get_stores` with no `chain` filter fans out to all three chains concurrently
(`src/tools/stores.ts:39`), and MCP clients can issue overlapping tool calls.

Do not treat the analysis below as confirmed. Write the reproduction first; if a case
turns out to be safe, close it out with a note.

## Case 1: concurrent `resetSession()` (`src/browser/session.ts:142`)

`resetSession` is not guarded by a promise or mutex, unlike `launch` and
`doInitialize`, which both have one (`launchPromise`, `initPromise`).

Two K-Ruoka calls blocked by Cloudflare at the same time both reach
`k-ruoka.ts:191` and both call `resetSession()`. Suspected consequences:

- Both call `context.close()` on the same context.
- Both `rmSync(dataDir, { recursive: true, force: true })` (`session.ts:155`).
- Worse ordering: A finishes `resetSession` and starts `launch()`, which writes a fresh
  profile into `dataDir`, while B's `rmSync` deletes it underneath. `launch` has its own
  wipe-and-retry (`session.ts:44-53`), so this may self-heal, at the cost of two
  browser launches.

A third caller holding a `page` reference from before the reset would call
`page.evaluate` on a closed context. `isBrowserDead` covers some of those messages
(`session.ts:21`) but by string matching, which is fragile.

Suspected fix: a generation counter plus a single-flight promise, so resets are
idempotent per generation. A caller that observed generation N asking for a reset when
the current generation is already N+1 should be a no-op rather than a second wipe.

## Case 2: `hashCache.clear()` racing `getHash` (`src/browser/s-kaupat.ts:245`)

```ts
if (PersistedQueryNotFoundSchema.safeParse(raw).success) {
	hashCache.clear();
	hash = await getHash("RemoteFilteredProducts");
```

`clear()` drops both `RemoteFilteredProducts` and `RemoteStoreSearch`. Suspected
problems:

- A concurrent store lookup that just read a valid `RemoteStoreSearch` hash is
  unaffected, but one about to read it now triggers a second full extraction.
- `extractHashes` opens a real browser page and navigates twice
  (`s-kaupat.ts:57,69`), so redundant extractions are expensive, not just untidy.
- If `extractPromise` is in flight when `clear()` runs, the in-flight extraction
  repopulates the cache and the caller that cleared it may then read a hash that was
  captured before its own clear.

Suspected fix: evict only the operation that failed, and version the cache so a clear
that races an in-flight extraction invalidates that extraction's result.

## Case 3: `alko` session refresh (`src/browser/alko.ts:117-120`)

```ts
sessionCookies = null;
const freshCookies = await ensureSession();
```

`ensureSession` reuses `bootstrapPromise` if one is in flight (`alko.ts:83`). Suspected
problem: caller A gets a 401, nulls `sessionCookies`, and awaits a `bootstrapPromise`
that caller B started *before* A's 401. That promise establishes a session A has already
decided is stale, so A retries with cookies that may be the same rejected ones and then
throws `Alko API rejected request after session refresh`.

Suspected fix: capture the session generation before the request and only bootstrap if
it has not advanced, rather than nulling shared state and awaiting whatever promise
exists.

## Suggested approach

1. Add a small single-flight/generation helper and unit tests that drive two concurrent
   callers through each path with a stubbed browser and stubbed `fetch`. These are
   testable without a real browser if the session module's dependencies are injectable,
   which they currently are not; see #9.
2. Only then change the production paths.

## Verification

Each case needs a test that fails before the fix. A test that passes both before and
after has not demonstrated the race.
