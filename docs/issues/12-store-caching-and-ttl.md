# Store caching is inconsistent across chains and never expires

Labels: `performance`, `priority:medium`

Status: read from code.

## Summary

Three chains, three different caching behaviours, none of them with a TTL.

| Chain | Cache | Invalidation | City query |
| --- | --- | --- | --- |
| K-Ruoka | none | n/a | fetches all, filters locally |
| S-Kaupat | `allStoresCache` | never | bypasses cache, re-paginates per city |
| Alko | `storeCache` | never | filters cache locally |

## Problems

**K-Ruoka refetches on every call.** `getStores` (`src/browser/k-ruoka.ts:215`) hits
`/kr-api/stores` through `page.evaluate` every time, then filters by city in memory
(line 238). Store lists change on the order of weeks. Every `get_stores` call pays a
browser round trip, and each one is a chance to hit the Cloudflare block path.

**S-Kaupat city queries are the worst case.** `getStores(city)` skips the cache entirely
(`s-kaupat.ts:381-385`) and calls `fetchAllStores(city)`, which paginates server-side.
The uncached path is the one a user is most likely to hit, since asking for stores in a
city is the normal way to use this tool. Meanwhile the cached path is the rarely-used
"all stores" case.

Since Alko and K-Ruoka both already filter locally, S-Kaupat should too: populate the
full cache once and filter in memory. That makes city queries free after the first call
and makes behaviour uniform across chains.

Caveat to verify: server-side `query` matching may not be equivalent to
`location.toLowerCase().includes(city)`. The S-Kaupat store `location` is
`postcodeName.default` (`s-kaupat.ts:353`), which may not be the city name in all cases.
Check a few cities before switching, and keep the server-side query if local filtering
loses results.

**No TTL anywhere.** Both caches live for the process lifetime. On Fly with
`min_machines_running = 0` and `auto_stop_machines = 'suspend'` the process may persist for
a long time across suspends, so "restart clears it" is not a real answer. A new store
never appears.

**Partial results can be cached permanently.** Related to #7: a truncated S-Kaupat
pagination result is cached and never retried.

**No negative-result handling.** A chain that throws is not cached, which is correct, but
there is also no backoff, so a persistently failing chain is retried on every call.

## Fix

A small shared TTL cache used by all three chains:

```ts
const STORE_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

interface Cached<T> { value: T; fetchedAt: number; }
```

Requirements:

- Single-flight, so concurrent `get_stores` calls with no `chain` filter do not trigger
  three duplicate upstream fetches. `get_stores` fans out concurrently
  (`src/tools/stores.ts:39`), and this is the same single-flight shape needed in #4.
- Cache the full list per chain and filter by city in memory.
- Do not cache a known-partial result (#7).
- Serve stale on refresh failure rather than propagating the error, with a warning log.
  A slightly stale store list is more useful than a failed tool call.

## Expected gain

`get_stores` becomes a memory lookup after the first call per chain. K-Ruoka drops a
browser round trip per call, which also removes its exposure to the Cloudflare reset path
for this tool. S-Kaupat city queries drop from N paginated HTTP requests to zero.

## Not in scope

Product search results should not be cached. Prices and availability are the point.
