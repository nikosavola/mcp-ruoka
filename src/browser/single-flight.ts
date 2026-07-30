// Generalizes the inline "if (promise) return promise; promise = fn().finally(() =>
// promise = null)" idiom already used ad hoc for launchPromise/initPromise in
// session.ts and per-key in store-cache.ts's `inflight` map. Concurrent callers that
// arrive while a run is active get the *same* promise instead of starting a redundant
// (and, for browser-driven work, expensive) run.
export function createSingleFlight<T>(): (fn: () => Promise<T>) => Promise<T> {
	let inflight: Promise<T> | null = null;

	return (fn) => {
		if (inflight) return inflight;
		const promise = fn().finally(() => {
			inflight = null;
		});
		inflight = promise;
		return promise;
	};
}
