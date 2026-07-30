import { describe, expect, test } from "bun:test";
import { alkoSearchResponseFixture } from "./__fixtures__/alko.ts";
import { AlkoProductSchema, mapProduct, ProductSearchResponseSchema } from "./alko.ts";

describe("mapProduct", () => {
	test("computes price-per-litre from price and volume", () => {
		const product = mapProduct(
			AlkoProductSchema.parse({
				id: "1",
				name: "Wine",
				price: 12.9,
				abv: 13.5,
				volume: 0.75,
				productGroupName: ["Punaviinit"],
			}),
		);
		// 12.9 / 0.75 = 17.2
		expect(product.unitPrice).toBe("17,20 €/l");
		expect(product.price).toBe(12.9);
		expect(product.abv).toBe(13.5);
		expect(product.category).toBe("Punaviinit");
	});

	test("null price yields null price and null unitPrice", () => {
		const product = mapProduct(
			AlkoProductSchema.parse({ id: "1", name: "Wine", price: null, volume: 0.75 }),
		);
		expect(product.price).toBeNull();
		expect(product.unitPrice).toBeNull();
	});

	// volume: 0 is falsy in JS, so `item.volume` short-circuits the `&&` before any
	// division happens — this must stay null, not Infinity or NaN.
	test("volume of 0 yields null unitPrice, not Infinity", () => {
		const product = mapProduct(
			AlkoProductSchema.parse({ id: "1", name: "Wine", price: 12.9, volume: 0 }),
		);
		expect(product.unitPrice).toBeNull();
		expect(product.unitPrice).not.toBe(Number.POSITIVE_INFINITY);
	});

	test("null volume yields null unitPrice", () => {
		const product = mapProduct(
			AlkoProductSchema.parse({ id: "1", name: "Wine", price: 12.9, volume: null }),
		);
		expect(product.unitPrice).toBeNull();
	});

	test("missing volume field (optional, absent) yields null unitPrice", () => {
		const product = mapProduct(AlkoProductSchema.parse({ id: "1", name: "Wine", price: 12.9 }));
		expect(product.unitPrice).toBeNull();
	});

	test("empty productGroupName yields null category", () => {
		const product = mapProduct(
			AlkoProductSchema.parse({ id: "1", name: "Beer", price: 8.5, productGroupName: [] }),
		);
		expect(product.category).toBeNull();
	});

	test("absent productGroupName yields null category", () => {
		const product = mapProduct(AlkoProductSchema.parse({ id: "1", name: "Beer", price: 8.5 }));
		expect(product.category).toBeNull();
	});

	test("missing abv yields null abv", () => {
		const product = mapProduct(AlkoProductSchema.parse({ id: "42", name: "Beer", price: 8.5 }));
		expect(product.abv).toBeNull();
	});

	// imageUrl is built unconditionally from the sku/id — unlike the other two
	// chains, there is no null-image branch here.
	test("imageUrl is always constructed from id", () => {
		const product = mapProduct(AlkoProductSchema.parse({ id: "999", name: "X", price: 1 }));
		expect(product.imageUrl).toBe(
			"https://images.alko.fi/images/cs_srgb,f_auto,t_products/cdn/999/999.jpg",
		);
	});

	test("brand is always null (Alko API has no brand field)", () => {
		const product = mapProduct(AlkoProductSchema.parse({ id: "1", name: "X", price: 1 }));
		expect(product.brand).toBeNull();
	});
});

// These assertions guard against the upstream Alko search API silently changing
// shape — the fixture is synthetic (see __fixtures__/alko.ts), not captured live.
describe("ProductSearchResponseSchema", () => {
	test("parses a well-formed search response fixture", () => {
		const parsed = ProductSearchResponseSchema.parse(alkoSearchResponseFixture);
		expect(parsed.value).toHaveLength(2);
		expect(parsed["@odata.count"]).toBe(2);

		const products = parsed.value.map(mapProduct);
		expect(products[0]?.name).toBe("Example Red Wine 750ml");
		expect(products[0]?.unitPrice).toBe("17,20 €/l");
		expect(products[1]?.unitPrice).toBeNull();
	});

	test("rejects a response missing the required value array", () => {
		const result = ProductSearchResponseSchema.safeParse({ "@odata.count": 1 });
		expect(result.success).toBe(false);
	});

	test("rejects a product item missing the required name field", () => {
		const result = ProductSearchResponseSchema.safeParse({
			value: [{ id: "1", price: 1 }],
		});
		expect(result.success).toBe(false);
	});
});
