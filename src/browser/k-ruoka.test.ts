import { describe, expect, test } from "bun:test";
import { kRuokaSearchResponseFixture } from "./__fixtures__/k-ruoka.ts";
import { ApiProductSchema, ApiSearchResponseSchema, parseProduct } from "./k-ruoka.ts";

function product(overrides: Record<string, unknown>) {
	return ApiProductSchema.parse({
		id: "item-1",
		product: {
			ean: "1234567890123",
			localizedName: { finnish: "Testituote" },
			...overrides,
		},
	});
}

describe("parseProduct", () => {
	test("maps full pricing and metadata", () => {
		const p = parseProduct(
			product({
				images: ["https://example.com/a.jpg"],
				mobilescan: {
					pricing: {
						normal: { price: 4.5, unitPrice: { value: 1.5, unit: "kg", contentSize: 3 } },
					},
				},
				brand: { name: "Valio" },
				category: { localizedName: { finnish: "Maito" } },
			}),
		);
		expect(p.price).toBe(4.5);
		expect(p.unitPrice).toBe("1,50 €/kg");
		expect(p.imageUrl).toBe("https://example.com/a.jpg");
		expect(p.brand).toBe("Valio");
		expect(p.category).toBe("Maito");
	});

	test("no mobilescan/pricing at all yields null price and unitPrice", () => {
		const p = parseProduct(product({}));
		expect(p.price).toBeNull();
		expect(p.unitPrice).toBeNull();
	});

	test("pricing present but no unitPrice sub-object yields null unitPrice", () => {
		const p = parseProduct(product({ mobilescan: { pricing: { normal: { price: 2.0 } } } }));
		expect(p.price).toBe(2.0);
		expect(p.unitPrice).toBeNull();
	});

	test("formats unit price with Finnish decimal comma", () => {
		const p = parseProduct(
			product({
				mobilescan: {
					pricing: {
						normal: { price: 1, unitPrice: { value: 10, unit: "l", contentSize: 1 } },
					},
				},
			}),
		);
		expect(p.unitPrice).toBe("10,00 €/l");
	});

	test("absent images yields null imageUrl", () => {
		const p = parseProduct(product({}));
		expect(p.imageUrl).toBeNull();
	});

	test("empty images array yields null imageUrl", () => {
		const p = parseProduct(product({ images: [] }));
		expect(p.imageUrl).toBeNull();
	});

	test("absent brand yields null brand", () => {
		const p = parseProduct(product({}));
		expect(p.brand).toBeNull();
	});

	test("absent category yields null category", () => {
		const p = parseProduct(product({}));
		expect(p.category).toBeNull();
	});

	// The ean -> id rename is a recent change (commit ef37b32); pin it so a
	// regression back to using the wrapper's `id` field is caught.
	test("id comes from product.ean, not the outer item id", () => {
		const p = parseProduct(
			ApiProductSchema.parse({
				id: "outer-id-should-not-be-used",
				product: { ean: "9999999999999", localizedName: { finnish: "X" } },
			}),
		);
		expect(p.id).toBe("9999999999999");
	});
});

// These assertions guard against the upstream K-Ruoka search API silently
// changing shape — the fixture is synthetic (see __fixtures__/k-ruoka.ts), not
// captured live.
describe("ApiSearchResponseSchema", () => {
	test("parses a well-formed search response fixture", () => {
		const parsed = ApiSearchResponseSchema.parse(kRuokaSearchResponseFixture);
		expect(parsed.result).toHaveLength(2);

		const products = (parsed.result ?? []).map(parseProduct);
		expect(products[0]?.name).toBe("Esimerkkituote 1L");
		expect(products[0]?.unitPrice).toBe("3,45 €/l");
		expect(products[1]?.price).toBeNull();
	});

	test("rejects a product missing the required ean field", () => {
		const result = ApiSearchResponseSchema.safeParse({
			result: [{ id: "x", product: { localizedName: { finnish: "No EAN" } } }],
		});
		expect(result.success).toBe(false);
	});

	// Both top-level fields are optional, so an empty object is technically valid —
	// documenting this rather than asserting something false. This schema alone
	// cannot catch an upstream response that drops both `result` and `error`.
	test("an empty object is a valid (if useless) response per the schema", () => {
		const result = ApiSearchResponseSchema.safeParse({});
		expect(result.success).toBe(true);
	});
});
