import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

// Case 3 (docs/issues/04-browser-session-concurrency-races.md): on a 401, alkoFetch
// unconditionally nulls the shared sessionCookies and re-bootstraps, even if a
// concurrent caller already refreshed the session *after* this request's cookies were
// captured. Demonstrated by driving the real, unmodified warmup()/searchProducts()
// against a stubbed global fetch — no real network. Every step is controlled with
// deferred promises and a stubbed Date.now, not timers, so it's deterministic.

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

describe("alko session refresh concurrency", () => {
	let originalFetch: typeof fetch;
	let originalDateNow: typeof Date.now;
	let csrfCallCount: number;
	let now: number;

	beforeEach(() => {
		originalFetch = globalThis.fetch;
		originalDateNow = Date.now;
		csrfCallCount = 0;
		now = originalDateNow();
		Date.now = () => now;
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		Date.now = originalDateNow;
	});

	test("a 401 does not discard a session a concurrent caller already refreshed", async () => {
		let searchCallCount = 0;
		const mainRequest = deferred<Response>();

		globalThis.fetch = mock(async (input: string | URL) => {
			const url = input.toString();

			if (url.includes("/api/auth/csrf")) {
				csrfCallCount++;
				return new Response(JSON.stringify({ csrfToken: `csrf-${csrfCallCount}` }), {
					status: 200,
					headers: { "set-cookie": `csrf-cookie=v${csrfCallCount}` },
				});
			}
			if (url.includes("/api/auth/callback/credentials")) {
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: {
						"set-cookie": `__Secure-next-auth.session-token=SESSION-${csrfCallCount}`,
					},
				});
			}
			if (url.includes("/api/search/product")) {
				searchCallCount++;
				if (searchCallCount === 1) {
					// Caller A's original request, using cookies captured before the
					// concurrent refresh below — held open until the test resolves it.
					return mainRequest.promise;
				}
				// Any retry: succeed.
				return new Response(JSON.stringify({ value: [] }), { status: 200 });
			}
			throw new Error(`Unexpected fetch to ${url}`);
		}) as unknown as typeof fetch;

		const alko = await import("./alko.ts");

		// Establish the initial session (bootstrap #1).
		await alko.warmup();
		expect(csrfCallCount).toBe(1);

		// Caller A captures the current (about-to-be-stale) cookies and sends its main
		// request, which is held open (not yet resolved).
		const searchResult = alko.searchProducts("wine", undefined, 5);
		await Promise.resolve();
		await Promise.resolve();
		expect(searchCallCount).toBe(1);

		// Time passes — the session's TTL elapses — and a concurrent caller (e.g. a
		// warmup ping, or another request) refreshes it: bootstrap #2, a completely
		// fresh, valid session that was never even tried yet.
		now += 60 * 60 * 1000;
		await alko.warmup();
		expect(csrfCallCount).toBe(2);

		// Only now does caller A's original (stale-cookie) request come back rejected.
		mainRequest.resolve(new Response(null, { status: 401 }));
		await expect(searchResult).resolves.toMatchObject({ chain: "alko" });

		// The fix: caller A's captured-cookie generation is older than the current one
		// (bootstrap #2 already advanced it), so it must not discard bootstrap #2's
		// still-untried session and pay for a third, redundant bootstrap.
		expect(csrfCallCount).toBe(2);
	});
});
