import * as z from "zod/v4";
import { logger } from "../logger.ts";
import type { Product, SearchResult, Store } from "../types.ts";
import { getBuildNumber, getPage, resetSession } from "./session.ts";
import { StoreCache } from "./store-cache.ts";

const API_TIMEOUT = 30_000;

const BlockedResponseSchema = z.object({
	_blocked: z.literal(true),
	_status: z.number(),
	_body: z.string(),
});

// A non-JSON or error response that isn't a Cloudflare challenge. Kept distinct
// from BlockedResponseSchema so callers don't pay for a full session reset
// (browser relaunch, dropped Cloudflare clearance) diagnosing something else.
const UnexpectedResponseSchema = z.object({
	_unexpected: z.literal(true),
	_status: z.number(),
	_body: z.string(),
});

const ApiProductSchema = z.object({
	id: z.string(),
	product: z.object({
		ean: z.string(),
		localizedName: z.object({ finnish: z.string() }),
		images: z.array(z.string()).optional(),
		mobilescan: z
			.object({
				pricing: z
					.object({
						normal: z
							.object({
								price: z.number(),
								unitPrice: z
									.object({
										value: z.number(),
										unit: z.string(),
										contentSize: z.number(),
									})
									.optional(),
							})
							.optional(),
					})
					.optional(),
			})
			.optional(),
		brand: z.object({ name: z.string() }).optional(),
		category: z
			.object({
				localizedName: z.object({ finnish: z.string() }).optional(),
			})
			.optional(),
	}),
});

const ApiSearchResponseSchema = z.object({
	result: z.array(ApiProductSchema).optional(),
	error: z.object({ message: z.string() }).optional(),
});

const SearchEvalResultSchema = z.union([
	BlockedResponseSchema,
	UnexpectedResponseSchema,
	ApiSearchResponseSchema,
]);
type SearchEvalResult = z.infer<typeof SearchEvalResultSchema>;

const ApiStoreSchema = z.object({
	id: z.string(),
	name: z.string(),
	chain: z.string(),
	chainName: z.string(),
	location: z.string(),
	isWebStore: z.boolean(),
});

const ApiStoresResponseSchema = z.object({
	results: z.array(ApiStoreSchema).optional(),
});

const StoresEvalResultSchema = z.union([
	BlockedResponseSchema,
	UnexpectedResponseSchema,
	ApiStoresResponseSchema,
]);
type StoresEvalResult = z.infer<typeof StoresEvalResultSchema>;

function isBlocked(
	data: SearchEvalResult | StoresEvalResult,
): data is z.infer<typeof BlockedResponseSchema> {
	return "_blocked" in data;
}

function isUnexpectedResponse(
	data: SearchEvalResult | StoresEvalResult,
): data is z.infer<typeof UnexpectedResponseSchema> {
	return "_unexpected" in data;
}

function parseProduct(item: z.infer<typeof ApiProductSchema>): Product {
	const p = item.product;
	const pricing = p.mobilescan?.pricing?.normal;
	const unitPrice = pricing?.unitPrice;

	return {
		name: p.localizedName.finnish,
		price: pricing?.price ?? null,
		unitPrice: unitPrice
			? `${unitPrice.value.toFixed(2).replace(".", ",")} €/${unitPrice.unit}`
			: null,
		id: p.ean,
		imageUrl: p.images?.[0] ?? null,
		brand: p.brand?.name ?? null,
		category: p.category?.localizedName?.finnish ?? null,
	};
}

// getPage() performs navigation and resolves the build number as a side
// effect, so the invariant is "call getPage(), then read the build number" —
// there is no independent way to obtain it. A null result here means
// navigation genuinely didn't resolve one, not that we forgot to look.
function resolveBuildNumber(fromSession: string | null): string {
	if (fromSession) return fromSession;

	const fallback = process.env.K_RUOKA_BUILD_NUMBER;
	if (fallback) {
		logger.warn(
			{ fallback },
			"K-Ruoka build number unavailable from session, using K_RUOKA_BUILD_NUMBER env fallback",
		);
		return fallback;
	}

	throw new Error(
		"K-Ruoka build number unavailable: navigation did not resolve one and K_RUOKA_BUILD_NUMBER is not set",
	);
}

async function fetchSearchApi(
	query: string,
	storeId: string,
	limit: number,
): Promise<SearchEvalResult> {
	const page = await getPage();
	const buildNumber = resolveBuildNumber(getBuildNumber());

	const raw = await page.evaluate(
		async ({
			query,
			storeId,
			limit,
			buildNumber,
			timeout,
		}: {
			query: string;
			storeId: string;
			limit: number;
			buildNumber: string;
			timeout: number;
		}) => {
			const params = new URLSearchParams({
				offset: "0",
				language: "fi",
				storeId,
				limit: String(limit),
				discountFilter: "false",
				isTosTrOffer: "false",
			});
			const res = await fetch(`/kr-api/v2/product-search/${encodeURIComponent(query)}?${params}`, {
				method: "POST",
				headers: {
					accept: "application/json",
					"x-k-build-number": buildNumber,
				},
				signal: AbortSignal.timeout(timeout),
			});
			const body = await res.text();
			const isCloudflareChallenge =
				res.status === 403 ||
				body.includes("cf-challenge") ||
				body.includes("cdn-cgi/challenge-platform") ||
				body.includes("Just a moment") ||
				body.includes("Attention Required");
			if (isCloudflareChallenge) {
				return { _blocked: true, _status: res.status, _body: body };
			}
			try {
				return JSON.parse(body);
			} catch {
				return { _unexpected: true, _status: res.status, _body: body };
			}
		},
		{ query, storeId, limit, buildNumber, timeout: API_TIMEOUT },
	);

	try {
		return SearchEvalResultSchema.parse(raw);
	} catch (err) {
		logger.error({ err }, "Unexpected search API response shape");
		throw err;
	}
}

async function fetchStoresApi(): Promise<StoresEvalResult> {
	const page = await getPage();

	const raw = await page.evaluate(async (timeout: number) => {
		const res = await fetch("/kr-api/stores", { signal: AbortSignal.timeout(timeout) });
		const body = await res.text();
		const isCloudflareChallenge =
			res.status === 403 ||
			body.includes("cf-challenge") ||
			body.includes("cdn-cgi/challenge-platform") ||
			body.includes("Just a moment") ||
			body.includes("Attention Required");
		if (isCloudflareChallenge) {
			return { _blocked: true, _status: res.status, _body: body };
		}
		try {
			return JSON.parse(body);
		} catch {
			return { _unexpected: true, _status: res.status, _body: body };
		}
	}, API_TIMEOUT);

	try {
		return StoresEvalResultSchema.parse(raw);
	} catch (err) {
		logger.error({ err }, "Unexpected stores API response shape");
		throw err;
	}
}

export async function searchProducts(
	query: string,
	storeId: string,
	limit: number,
): Promise<SearchResult> {
	logger.info({ query, storeId, limit }, "K-Ruoka product search");

	let data = await fetchSearchApi(query, storeId, limit);

	if (isBlocked(data)) {
		logger.warn({ status: data._status }, "Cloudflare block on product search, resetting session");
		await resetSession();
		data = await fetchSearchApi(query, storeId, limit);
		if (isBlocked(data)) {
			throw new Error("Blocked by Cloudflare after session reset");
		}
	}

	if (isUnexpectedResponse(data)) {
		logger.warn(
			{ status: data._status, body: data._body.slice(0, 300) },
			"Unexpected K-Ruoka search response",
		);
		throw new Error(
			`Unexpected K-Ruoka search response (status ${data._status}): ${data._body.slice(0, 300)}`,
		);
	}

	if (data.error) {
		throw new Error(`K-Ruoka API error: ${data.error.message}`);
	}

	const products = (data.result ?? []).map(parseProduct);

	logger.info({ query, resultCount: products.length }, "K-Ruoka search completed");

	return {
		products,
		totalCount: products.length,
		query,
		storeId,
		chain: "k-ruoka",
	};
}

const storeCache = new StoreCache("k-ruoka");

async function fetchAllStores(): Promise<Store[]> {
	logger.info("Fetching K-Ruoka stores");

	let data = await fetchStoresApi();

	if (isBlocked(data)) {
		logger.warn({ status: data._status }, "Cloudflare block on stores fetch, resetting session");
		await resetSession();
		data = await fetchStoresApi();
		if (isBlocked(data)) {
			throw new Error("Blocked by Cloudflare after session reset");
		}
	}

	if (isUnexpectedResponse(data)) {
		logger.warn(
			{ status: data._status, body: data._body.slice(0, 300) },
			"Unexpected K-Ruoka stores response",
		);
		throw new Error(
			`Unexpected K-Ruoka stores response (status ${data._status}): ${data._body.slice(0, 300)}`,
		);
	}

	return (data.results ?? [])
		.filter((s) => s.isWebStore)
		.map((s) => ({
			id: s.id,
			name: s.name,
			chain: "k-ruoka" as const,
			location: s.location,
		}));
}

export async function getStores(city?: string): Promise<Store[]> {
	const stores = await storeCache.get("all", async () => {
		const list = await fetchAllStores();
		return { stores: list, cacheable: true };
	});

	let filtered = stores;
	if (city) {
		const lower = city.toLowerCase();
		filtered = stores.filter((s) => s.location.toLowerCase().includes(lower));
	}

	logger.info({ city: city ?? "all", storeCount: filtered.length }, "K-Ruoka stores fetched");

	return filtered;
}
