# S-Kaupat store pagination truncates silently and has no cursor-progress guard

Labels: `bug`, `reliability`, `priority:low`

Status: read from code.

## Summary

`fetchAllStoresWithHash` (`src/browser/s-kaupat.ts:339`) caps at 50 pages with no signal
when the cap is hit:

```ts
const MAX_STORE_PAGES = 50;
// ...
do {
	const parsed = await fetchStoreSearchPage(query, cursor, hash);
	// ...
	cursor = result.cursor;
	pages++;
} while (cursor && pages < MAX_STORE_PAGES);
```

## Problems

**Truncation is invisible.** When `pages` reaches 50 with a non-null cursor, the function
returns a partial list indistinguishable from a complete one. The caller logs
`storeCount` (`s-kaupat.ts:391`) as if it were the total. The response also carries
`totalCount` from the API (`StoreSearchResponseSchema`, line 290) which is parsed and
then discarded, so the data needed to detect truncation is already on hand and thrown
away.

**No cursor-progress check.** If the API returns the same cursor repeatedly, the loop
issues 50 identical requests before stopping. A cursor that fails to advance is a server
bug, but the client should not amplify it into 50 calls.

**Partial results get cached permanently.** `allStoresCache` (`s-kaupat.ts:298`) is set
from whatever `fetchAllStores` returned and never invalidated, so one truncated fetch
poisons every later `get_stores` call for the process lifetime. See #12.

## Fix

Compare against the API's own total and log when the result is short:

```ts
const { totalCount } = parsed.data.searchStores;
// after the loop
if (cursor) {
	logger.warn(
		{ pages, fetched: stores.length, totalCount },
		"S-Kaupat store pagination hit page cap, result is partial",
	);
}
```

Guard cursor progress:

```ts
if (result.cursor === cursor) {
	logger.warn({ cursor }, "S-Kaupat cursor did not advance, stopping");
	break;
}
```

Decide explicitly whether a partial list should be cached. Given #12 adds a TTL, the
safer behaviour is to skip caching a known-partial result so the next call retries.

Consider whether `MAX_STORE_PAGES = 50` is even the right shape. The page size is not
visible in this code, so the cap is in unknown units. Bounding on total elapsed time or
on `totalCount` would be more meaningful than on page count.

## Related

`getStores(city)` bypasses the cache entirely and re-paginates per city
(`s-kaupat.ts:381-385`). Addressed in #12.
