import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

// This file is the single owner of mock.module("playwright-extra") / ("node:fs") for
// the whole suite: bun test shares one module registry across files, and mock.module
// overwrites a module's exports in place once loaded (per bun's own docs) rather than
// scoping the replacement to this file — so a second file mocking the same specifier
// would silently clobber this one (confirmed empirically: it broke resetSession()
// calls in a sibling file when tried). Case 2 (s-kaupat hashCache races) is tested
// here too, against the same fake chromium, rather than in its own file, to keep that
// invariant obviously true instead of relying on remembering not to violate it.
const existsSyncMock = mock(() => true);
const rmSyncMock = mock(() => {});

mock.module("node:fs", () => ({
	existsSync: existsSyncMock,
	rmSync: rmSyncMock,
}));

function makeKRuokaFakePage() {
	let closed = false;
	return {
		isClosed: () => closed,
		close: mock(async () => {
			// Resolve on a later microtask, like a real close() would, so two
			// concurrent resetSession() calls both observe isClosed() === false
			// before either close() settles.
			await Promise.resolve();
			closed = true;
		}),
		url: mock(() => "https://www.k-ruoka.fi/kauppa"),
		goto: mock(async () => ({ headerValue: async () => "12345" })),
		waitForFunction: mock(async () => {}),
		evaluate: mock(async () => null),
	};
}

// Case 2 tests swap this in to control what ctx.newPage() returns, without touching
// how launchPersistentContext/newPage are wired up.
let newPageOverride: (() => Promise<unknown>) | null = null;

function makeFakeContext() {
	return {
		route: mock(async () => {}),
		newPage: mock(async () => (newPageOverride ? newPageOverride() : makeKRuokaFakePage())),
		close: mock(async () => {}),
	};
}

const createdContexts: Array<ReturnType<typeof makeFakeContext>> = [];
const launchPersistentContext = mock(async () => {
	const ctx = makeFakeContext();
	createdContexts.push(ctx);
	return ctx;
});

mock.module("playwright-extra", () => ({
	chromium: {
		use: () => {},
		launchPersistentContext,
	},
}));

const session = await import("./session.ts");
const sKaupat = await import("./s-kaupat.ts");

// Every test starts from a clean, unlaunched session so launchPersistentContext
// call counts and created-context tracking stay meaningful per test.
beforeEach(async () => {
	await session.closeBrowser();
	createdContexts.length = 0;
	newPageOverride = null;
	launchPersistentContext.mockClear();
	existsSyncMock.mockClear();
	rmSyncMock.mockClear();
});

// Case 1 (docs/issues/04-browser-session-concurrency-races.md): two callers blocked
// by Cloudflare at the same time both call resetSession() with no guard between
// them. Demonstrates the race by driving the real exported resetSession()/getContext()/
// getPage() against a stubbed playwright-extra chromium and node:fs — no real browser,
// network, or filesystem access.
describe("resetSession concurrency", () => {
	test("two concurrent resetSession() calls close the context exactly once, not twice", async () => {
		const context = await session.getContext();
		await session.getPage();

		await Promise.all([session.resetSession(), session.resetSession()]);

		expect(context.close).toHaveBeenCalledTimes(1);
	});

	test("two concurrent resetSession() calls close the page exactly once, not twice", async () => {
		await session.getContext();
		const page = await session.getPage();

		await Promise.all([session.resetSession(), session.resetSession()]);

		expect(page.close).toHaveBeenCalledTimes(1);
	});

	test("two concurrent resetSession() calls wipe the data dir exactly once, not twice", async () => {
		await session.getContext();
		await session.getPage();

		await Promise.all([session.resetSession(), session.resetSession()]);

		expect(rmSyncMock).toHaveBeenCalledTimes(1);
	});

	test("a third concurrent resetSession() call joins the same in-flight reset", async () => {
		await session.getContext();
		await session.getPage();

		await Promise.all([session.resetSession(), session.resetSession(), session.resetSession()]);

		expect(createdContexts[0]?.close).toHaveBeenCalledTimes(1);
	});

	test("session state is usable again after a concurrent reset settles", async () => {
		await session.getContext();
		await session.getPage();

		await Promise.all([session.resetSession(), session.resetSession()]);

		// A fresh launch should happen exactly once for the next caller, not be
		// left in a half-reset state.
		launchPersistentContext.mockClear();
		await session.getContext();
		expect(launchPersistentContext).toHaveBeenCalledTimes(1);
	});
});

// Case 2 (docs/issues/04-browser-session-concurrency-races.md): a concurrent caller's
// hashCache eviction races an in-flight extraction. Demonstrated by driving the real,
// unmodified extractHashes()/getHash()/searchProducts()/warmup() against the fake
// chromium above (via the real session.ts) and a stubbed global fetch — every step of
// the race is controlled with deferred promises, not timers.
describe("s-kaupat hashCache concurrency", () => {
	function deferred<T = void>() {
		let resolve!: (value: T) => void;
		const promise = new Promise<T>((res) => {
			resolve = res;
		});
		return { promise, resolve };
	}

	async function flush(times = 20): Promise<void> {
		for (let i = 0; i < times; i++) {
			await Promise.resolve();
		}
	}

	type RouteHandler = (route: {
		request: () => { url: () => string };
		fulfill: (opts: unknown) => Promise<void>;
	}) => Promise<void>;

	function hashRequestUrl(operationName: string, hash: string): string {
		const url = new URL("https://api.s-kaupat.fi/");
		url.searchParams.set("operationName", operationName);
		url.searchParams.set(
			"extensions",
			JSON.stringify({ persistedQuery: { version: 1, sha256Hash: hash } }),
		);
		return url.toString();
	}

	function fireHash(handler: RouteHandler, operationName: string, hash: string) {
		return handler({
			request: () => ({ url: () => hashRequestUrl(operationName, hash) }),
			fulfill: async () => {},
		});
	}

	// The first extraction is choreographed precisely (deferred gotos) so the test can
	// inject a concurrent eviction mid-run. Any later extraction (the bounded retry in
	// getHash) uses makeFastPage() below and auto-resolves — its exact timing isn't
	// what's under test.
	function makeControlledPage() {
		const gotoSearch = deferred<{ headerValue: () => Promise<string | null> }>();
		const gotoStore = deferred<{ headerValue: () => Promise<string | null> }>();
		let routeHandler: RouteHandler | null = null;

		const page = {
			route: mock(async (_pattern: string, handler: RouteHandler) => {
				routeHandler = handler;
			}),
			goto: mock((url: string) =>
				url.includes("hakutulokset") ? gotoSearch.promise : gotoStore.promise,
			),
			waitForTimeout: mock(() => new Promise(() => {})), // never wins the race in this test
			evaluate: mock(async () => null),
			locator: mock(() => ({
				isVisible: async () => true,
				click: async () => {},
			})),
			close: mock(async () => {}),
		};

		return {
			page,
			gotoSearch,
			gotoStore,
			fireCapturedRoute: (operationName: string, hash: string) => {
				if (!routeHandler) throw new Error("route() was never called");
				return fireHash(routeHandler, operationName, hash);
			},
		};
	}

	function makeFastPage(hashSuffix: string) {
		let routeHandler: RouteHandler | null = null;
		return {
			route: mock(async (_pattern: string, handler: RouteHandler) => {
				routeHandler = handler;
			}),
			goto: mock(async (url: string) => {
				if (url.includes("hakutulokset") && routeHandler) {
					await fireHash(routeHandler, "RemoteFilteredProducts", `H-${hashSuffix}`);
				}
				return { headerValue: async () => null };
			}),
			waitForTimeout: mock(() => new Promise(() => {})),
			evaluate: mock(async () => null),
			locator: mock(() => ({
				isVisible: async () => false, // skip the store-search phase entirely
				click: async () => {},
			})),
			close: mock(async () => {}),
		};
	}

	let originalFetch: typeof fetch;

	beforeEach(() => {
		originalFetch = globalThis.fetch;
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	test("a concurrent eviction during extraction does not make a successful extraction throw", async () => {
		const controlled = makeControlledPage();
		let newPageCallCount = 0;
		newPageOverride = async () => {
			newPageCallCount++;
			return newPageCallCount === 1 ? controlled.page : makeFastPage(String(newPageCallCount));
		};

		globalThis.fetch = mock(async (input: string | URL) => {
			const url = new URL(input.toString());
			const operationName = url.searchParams.get("operationName");
			const ext = url.searchParams.get("extensions");
			const hash = ext
				? (JSON.parse(ext) as { persistedQuery: { sha256Hash: string } }).persistedQuery.sha256Hash
				: null;

			if (operationName === "RemoteFilteredProducts" && hash === "H1") {
				// The trigger: the *first* hash this test's extraction captures gets
				// reported back as expired, forcing an eviction while the same
				// extraction is still mid-flight capturing the second op.
				return new Response(
					JSON.stringify({ errors: [{ extensions: { code: "PERSISTED_QUERY_NOT_FOUND" } }] }),
					{ status: 200 },
				);
			}
			return new Response(
				JSON.stringify({ data: { store: { products: { total: 0, productListItems: [] } } } }),
				{ status: 200 },
			);
		}) as unknown as typeof fetch;

		const warmupResult = sKaupat.warmup();

		// Let extraction reach the point where it's waiting on the first navigation.
		await flush();
		controlled.gotoSearch.resolve({ headerValue: async () => null });
		await flush();
		// Capture RemoteFilteredProducts=H1 and let the race window open before the
		// second navigation (RemoteStoreSearch) is reached.
		await controlled.fireCapturedRoute("RemoteFilteredProducts", "H1");
		await flush();

		// Concurrent caller: reads the just-captured H1, gets told it's expired, and
		// evicts it — while extraction is still paused before capturing RemoteStoreSearch.
		const searchResult = sKaupat.searchProducts("beer", "store-1", 5);
		await flush();

		// Now let extraction finish its second navigation and capture the other hash.
		controlled.gotoStore.resolve({ headerValue: async () => null });
		await flush();
		await controlled.fireCapturedRoute("RemoteStoreSearch", "S1");
		await flush();

		// The extraction genuinely captured RemoteFilteredProducts (H1) before the
		// concurrent delete — it must not reject warmup() over that. This is the
		// actual race: before the fix, extraction's own success check read the
		// shared (externally-mutated) hashCache and threw a false "Failed to
		// extract" error despite having captured the hash correctly.
		await expect(warmupResult).resolves.toBeUndefined();

		// searchResult still legitimately fails: it deleted the one key it needed
		// right before the in-flight extraction (which had already captured that
		// key and doesn't recapture it) finished. That's an honest "hash not
		// found", not the false failure above, and not something this fix claims
		// to solve — no retry/versioning was added for it (see report).
		await expect(searchResult).rejects.toThrow(
			"S-Kaupat persisted query hash not found for: RemoteFilteredProducts",
		);
	});
});
