import { describe, expect, test } from "bun:test";
import { sKaupatSearchResponseFixture } from "./__fixtures__/s-kaupat.ts";
import { mapProduct, ProductListItemSchema, SearchResponseSchema } from "./s-kaupat.ts";

function item(productOverrides: Record<string, unknown>) {
	return ProductListItemSchema.parse({
		product: {
			name: "Testituote",
			ean: "1234567890123",
			price: null,
			brandName: null,
			pricing: {
				currentPrice: null,
				comparisonPrice: null,
				comparisonUnit: null,
				campaignPrice: null,
			},
			productDetails: { productImages: { mainImage: null } },
			hierarchyPath: [],
			...productOverrides,
		},
	});
}

describe("mapProduct", () => {
	test("computes unitPrice from comparisonPrice and comparisonUnit", () => {
		const p = mapProduct(
			item({
				pricing: {
					currentPrice: 3.2,
					comparisonPrice: 3.2,
					comparisonUnit: "KG",
					campaignPrice: null,
				},
			}),
		);
		expect(p.unitPrice).toBe("3,20 €/kg");
	});

	test("comparisonUnit null yields null unitPrice even with a comparisonPrice", () => {
		const p = mapProduct(
			item({
				pricing: {
					currentPrice: 3.2,
					comparisonPrice: 3.2,
					comparisonUnit: null,
					campaignPrice: null,
				},
			}),
		);
		expect(p.unitPrice).toBeNull();
	});

	test("comparisonPrice null yields null unitPrice", () => {
		const p = mapProduct(
			item({
				pricing: {
					currentPrice: 3.2,
					comparisonPrice: null,
					comparisonUnit: "KG",
					campaignPrice: null,
				},
			}),
		);
		expect(p.unitPrice).toBeNull();
	});

	test("price falls back to top-level price when currentPrice is null", () => {
		const p = mapProduct(item({ price: 5.5 }));
		expect(p.price).toBe(5.5);
	});

	test("currentPrice takes precedence over top-level price", () => {
		const p = mapProduct(
			item({
				price: 5.5,
				pricing: {
					currentPrice: 4.4,
					comparisonPrice: null,
					comparisonUnit: null,
					campaignPrice: null,
				},
			}),
		);
		expect(p.price).toBe(4.4);
	});

	test("null mainImage yields null imageUrl", () => {
		const p = mapProduct(item({}));
		expect(p.imageUrl).toBeNull();
	});

	test("mainImage builds a concrete URL from the template", () => {
		const p = mapProduct(
			item({
				productDetails: {
					productImages: {
						mainImage: { urlTemplate: "https://cdn.example.com/{MODIFIERS}/x.{EXTENSION}" },
					},
				},
			}),
		);
		expect(p.imageUrl).toBe("https://cdn.example.com/w_200,h_200/x.png");
	});

	test("empty hierarchyPath yields null category", () => {
		const p = mapProduct(item({ hierarchyPath: [] }));
		expect(p.category).toBeNull();
	});

	test("category comes from the first hierarchyPath entry", () => {
		const p = mapProduct(item({ hierarchyPath: [{ name: "Maitotuotteet" }, { name: "Ruoka" }] }));
		expect(p.category).toBe("Maitotuotteet");
	});

	test("null brandName yields null brand", () => {
		const p = mapProduct(item({ brandName: null }));
		expect(p.brand).toBeNull();
	});
});

// These assertions guard against the upstream S-Kaupat GraphQL API silently
// changing shape — the fixture is synthetic (see __fixtures__/s-kaupat.ts), not
// captured live.
describe("SearchResponseSchema", () => {
	test("parses a well-formed search response fixture", () => {
		const parsed = SearchResponseSchema.parse(sKaupatSearchResponseFixture);
		expect(parsed.data.store.products.total).toBe(2);

		const products = parsed.data.store.products.productListItems.map(mapProduct);
		expect(products[0]?.name).toBe("Esimerkkituote");
		expect(products[0]?.unitPrice).toBe("3,20 €/kg");
		expect(products[1]?.imageUrl).toBeNull();
		expect(products[1]?.category).toBeNull();
	});

	test("rejects a product missing the required ean field", () => {
		const result = SearchResponseSchema.safeParse({
			data: {
				store: {
					products: {
						total: 1,
						productListItems: [
							{
								product: {
									name: "No EAN",
									price: null,
									brandName: null,
									pricing: {
										currentPrice: null,
										comparisonPrice: null,
										comparisonUnit: null,
										campaignPrice: null,
									},
									productDetails: { productImages: { mainImage: null } },
									hierarchyPath: [],
								},
							},
						],
					},
				},
			},
		});
		expect(result.success).toBe(false);
	});
});
