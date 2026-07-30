import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { chromium } from "playwright-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import { logger } from "../logger.ts";
import { createSingleFlight } from "./single-flight.ts";

chromium.use(StealthPlugin());

const BASE_URL = "https://www.k-ruoka.fi";

let context: BrowserContext | null = null;
let page: Page | null = null;
let buildNumber: string | null = null;
// Tracks whether navigateToSite has run this session, regardless of whether
// extraction succeeded — bounds the re-navigate-on-null-buildNumber retry to
// once per session instead of once per getPage() call.
let buildNumberAttempted = false;
let initPromise: Promise<Page> | null = null;
let launchPromise: Promise<void> | null = null;

const dataDir =
	process.env.BROWSER_DATA_DIR ?? join(import.meta.dirname, "..", "..", ".browser-data");

function isBrowserDead(err: unknown): boolean {
	if (!(err instanceof Error)) return false;
	const msg = err.message.toLowerCase();
	return (
		msg.includes("target closed") ||
		msg.includes("browser has been closed") ||
		msg.includes("browser.close") ||
		msg.includes("protocol error") ||
		msg.includes("connection refused")
	);
}

async function launch(): Promise<void> {
	logger.info({ dataDir }, "Launching browser");
	try {
		context = await chromium.launchPersistentContext(dataDir, {
			headless: true,
			userAgent:
				"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
			locale: "fi-FI",
		});
	} catch (err) {
		// Stale lock files or corrupted profile from unclean shutdown
		logger.warn({ err }, "Browser launch failed, cleaning data dir and retrying");
		if (existsSync(dataDir)) {
			rmSync(dataDir, { recursive: true, force: true });
		}
		context = await chromium.launchPersistentContext(dataDir, {
			headless: true,
			userAgent:
				"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
			locale: "fi-FI",
		});
	}
	logger.info("Browser launched");
}

async function navigateToSite(p: Page): Promise<void> {
	logger.info("Navigating to K-Ruoka");
	const response = await p.goto(`${BASE_URL}/kauppa`, {
		waitUntil: "domcontentloaded",
		timeout: 30000,
	});
	try {
		await p.waitForFunction('document.title !== "Just a moment..."', {
			timeout: 15000,
		});
	} catch {
		throw new Error("Cloudflare challenge timed out — may require interactive verification");
	}
	logger.info("Cloudflare challenge passed");

	buildNumber = (await response?.headerValue("k-ruoka-build")) ?? null;

	// Fallback: not all responses include the header
	if (!buildNumber) {
		buildNumber = await p.evaluate(`
			(() => {
				for (const s of document.querySelectorAll("script")) {
					const match = s.textContent?.match(/"release":"(\\d+)"/);
					if (match?.[1]) return match[1];
				}
				return null;
			})()
		`);
	}
	buildNumberAttempted = true;
	logger.info({ buildNumber }, "Build number resolved");
}

async function ensureLaunched(): Promise<void> {
	if (context) return;
	if (launchPromise) return launchPromise;
	launchPromise = launch().finally(() => {
		launchPromise = null;
	});
	return launchPromise;
}

export async function getContext(): Promise<BrowserContext> {
	await ensureLaunched();
	if (!context) throw new Error("Browser context not initialized");
	return context;
}

async function doInitialize(): Promise<Page> {
	await ensureLaunched();

	if (!page || page.isClosed()) {
		if (!context) throw new Error("Browser context not initialized");
		page = await context.newPage();
	}

	// Needed to obtain Cloudflare cookies before API calls work. Also re-run once
	// per session if navigation never actually attempted to resolve buildNumber,
	// so getPage() genuinely guarantees "navigated, and tried to resolve the
	// build number" rather than silently leaving callers with a missing value.
	// Bounded by buildNumberAttempted rather than retried on every call: once
	// extraction fails there's no new information in retrying again immediately,
	// and unconditional retries would cost a full navigation + Cloudflare wait
	// per call on paths (like fetchStoresApi) that don't even use buildNumber.
	if (!page.url().startsWith(BASE_URL) || !buildNumberAttempted) {
		await navigateToSite(page);
	}

	return page;
}

export async function getPage(): Promise<Page> {
	if (initPromise) return initPromise;
	initPromise = doInitialize()
		.catch(async (err) => {
			if (isBrowserDead(err)) {
				logger.warn({ err }, "Browser process dead, resetting session");
				await resetSession();
				return doInitialize();
			}
			throw err;
		})
		.finally(() => {
			initPromise = null;
		});
	return initPromise;
}

// Call getPage() first — navigation is what resolves this. There is no
// hardcoded fallback here; a null return means the build number is genuinely
// unavailable and callers must decide how to handle that explicitly.
export function getBuildNumber(): string | null {
	return buildNumber;
}

// Unguarded, this ran concurrently for every caller blocked by Cloudflare at once:
// double context.close() and double rmSync (demonstrated in session.test.ts).
// Single-flighted like launch()/doInitialize() so overlapping callers share one reset
// instead of each tearing down the same state.
//
// This does NOT close the sequential "worse ordering" case from the issue: caller A's
// resetSession() finishes, A calls launch() and writes a fresh profile, then a *later*
// (not concurrent — single-flight only dedupes overlapping calls) resetSession() from
// caller B rmSyncs that fresh profile out from under it. Not demonstrated or fixed
// here; would need generation-tagging launch()'s writes too.
const singleFlightReset = createSingleFlight<void>();

export async function resetSession(): Promise<void> {
	return singleFlightReset(doResetSession);
}

async function doResetSession(): Promise<void> {
	logger.warn("Resetting browser session");
	if (page && !page.isClosed()) {
		await page.close().catch(() => {});
	}
	page = null;

	if (context) {
		await context.close().catch(() => {});
	}
	context = null;

	if (existsSync(dataDir)) {
		rmSync(dataDir, { recursive: true, force: true });
		logger.info({ dataDir }, "Browser data directory removed");
	}

	buildNumber = null;
	buildNumberAttempted = false;
}

// Plain function, not a signal handler — the browser module can't see the HTTP
// server, so the caller (src/index.ts) owns signal handling and drain ordering.
export async function closeBrowser(): Promise<void> {
	if (page && !page.isClosed()) {
		await page.close().catch(() => {});
	}
	page = null;

	if (context) {
		await context.close().catch(() => {});
	}
	context = null;
}
