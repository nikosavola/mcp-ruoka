/**
 * Extracts S-Kaupat persisted query hashes by intercepting Apollo Client requests.
 *
 * Navigates to the search page and the stores page and captures the outgoing
 * GraphQL request URLs via Playwright route interception (bypasses CORS).
 * Returns the hashes keyed by operation name.
 *
 * Standalone debugging CLI, run via `bun run extract-hashes`. Mirrors the
 * extraction logic in src/browser/s-kaupat.ts's extractHashes, but that one
 * is not exported (it's tied to the shared browser session), so this script
 * keeps its own copy. Console output is intentional here - see CLAUDE.md's
 * pino exemption for standalone scripts.
 */
import { chromium } from "playwright";

const TARGET_OPS = new Set(["RemoteFilteredProducts", "RemoteStoreSearch"]);

async function extractHashes(): Promise<Map<string, string>> {
	const hashes = new Map<string, string>();
	const waiters = new Map<string, () => void>();
	function waitForHash(op: string, timeoutMs: number): Promise<void> {
		if (hashes.has(op)) return Promise.resolve();
		return Promise.race([
			new Promise<void>((resolve) => waiters.set(op, resolve)),
			Bun.sleep(timeoutMs),
		]);
	}

	const browser = await chromium.launch({ headless: true });
	const page = await browser.newPage();

	await page.route("https://api.s-kaupat.fi/**", async (route) => {
		const url = new URL(route.request().url());
		const op = url.searchParams.get("operationName");
		const ext = url.searchParams.get("extensions");

		if (op && ext) {
			try {
				const parsed = JSON.parse(ext);
				const hash = parsed?.persistedQuery?.sha256Hash;
				if (hash) {
					hashes.set(op, hash);
					waiters.get(op)?.();
				}
			} catch {}
		}

		// Mock response so the page continues rendering
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ data: {} }),
		});
	});

	// Product search hash: navigate to search results page
	await page.goto("https://www.s-kaupat.fi/hakutulokset?queryString=test", {
		waitUntil: "commit",
		timeout: 30_000,
	});
	await waitForHash("RemoteFilteredProducts", 15_000);

	// Store search hash: navigate to a store page and click "show more"
	await page.goto("https://www.s-kaupat.fi/myymalat/prisma", {
		waitUntil: "domcontentloaded",
		timeout: 30_000,
	});
	await page.evaluate(`document.getElementById("usercentrics-root")?.remove()`);
	const btn = page.locator("button", { hasText: "Näytä lisää" });
	if (await btn.isVisible({ timeout: 5_000 }).catch(() => false)) {
		await btn.click();
		await waitForHash("RemoteStoreSearch", 10_000);
	}

	await browser.close();
	return hashes;
}

const hashes = await extractHashes();
for (const [op, hash] of hashes) {
	const marker = TARGET_OPS.has(op) ? " ✓" : "";
	console.log(`${op}: ${hash}${marker}`);
}

// RemoteFilteredProducts is required for the server to function at all, so its
// absence is a hard failure. RemoteStoreSearch depends on the stores page
// rendering a "show more" button that isn't always present - missing it is
// worth flagging but shouldn't fail a script whose job is diagnosis.
if (!hashes.has("RemoteFilteredProducts")) {
	console.error("\nRemoteFilteredProducts hash not found!");
	process.exit(1);
}
if (!hashes.has("RemoteStoreSearch")) {
	console.error("\nWarning: RemoteStoreSearch hash not captured (button may not have appeared)");
}
