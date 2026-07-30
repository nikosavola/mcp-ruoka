// Synthetic fixture shaped to match SearchResponseSchema (S-Kaupat GraphQL
// product search response) as of 2026-07-30. Not captured from live traffic (no
// network access from this environment) — hand-built from the schema definitions
// in s-kaupat.ts. Update this alongside the schema if the real API shape is ever
// confirmed to differ.
export const sKaupatSearchResponseFixture = {
	data: {
		store: {
			products: {
				total: 2,
				productListItems: [
					{
						product: {
							name: "Esimerkkituote",
							ean: "6410405176692",
							price: 3.45,
							brandName: "Pirkka",
							pricing: {
								currentPrice: 3.2,
								comparisonPrice: 3.2,
								comparisonUnit: "KG",
								campaignPrice: null,
							},
							productDetails: {
								productImages: {
									mainImage: { urlTemplate: "https://cdn.example.com/{MODIFIERS}/x.{EXTENSION}" },
								},
							},
							hierarchyPath: [{ name: "Maitotuotteet" }, { name: "Ruoka" }],
						},
					},
					{
						product: {
							name: "Tuote ilman kuvaa",
							ean: "6410405176708",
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
};
