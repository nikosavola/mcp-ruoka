import { logger } from "../logger.ts";
import type { Store } from "../types.ts";

export const STORE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

interface CacheEntry {
	stores: Store[];
	fetchedAt: number;
}

export interface StoreFetchResult {
	stores: Store[];
	// false skips persisting the result (e.g. a truncated pagination run), so the
	// next call retries instead of permanently serving a partial store list.
	cacheable: boolean;
}

// Shared by all three chains: per-key TTL cache with single-flight refresh and
// stale-on-failure fallback. A chain that starts failing keeps serving its last
// good list instead of erroring every call or refetching on every call.
export class StoreCache {
	private readonly entries = new Map<string, CacheEntry>();
	private readonly inflight = new Map<string, Promise<Store[]>>();

	constructor(
		private readonly chain: string,
		private readonly ttlMs: number = STORE_CACHE_TTL_MS,
	) {}

	async get(key: string, fetcher: () => Promise<StoreFetchResult>): Promise<Store[]> {
		const cached = this.entries.get(key);
		if (cached && Date.now() - cached.fetchedAt < this.ttlMs) {
			return cached.stores;
		}

		const existing = this.inflight.get(key);
		if (existing) return existing;

		const promise = fetcher()
			.then(({ stores, cacheable }) => {
				if (cacheable) {
					this.entries.set(key, { stores, fetchedAt: Date.now() });
				}
				return stores;
			})
			.catch((err: unknown) => {
				if (cached) {
					logger.warn(
						{ err, chain: this.chain, key },
						"Store refresh failed, serving stale cached store list",
					);
					return cached.stores;
				}
				throw err;
			})
			.finally(() => {
				this.inflight.delete(key);
			});

		this.inflight.set(key, promise);
		return promise;
	}
}
