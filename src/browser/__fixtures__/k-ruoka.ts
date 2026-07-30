// Synthetic fixture shaped to match ApiSearchResponseSchema (K-Ruoka product
// search response) as of 2026-07-30. Not captured from live traffic (no network
// access from this environment) — hand-built from the schema definitions in
// k-ruoka.ts. Update this alongside the schema if the real API shape is ever
// confirmed to differ.
export const kRuokaSearchResponseFixture = {
	result: [
		{
			id: "item-1",
			product: {
				ean: "6410405176692",
				localizedName: { finnish: "Esimerkkituote 1L" },
				images: ["https://example.com/image1.jpg"],
				mobilescan: {
					pricing: {
						normal: {
							price: 3.45,
							unitPrice: { value: 3.45, unit: "l", contentSize: 1 },
						},
					},
				},
				brand: { name: "Esimerkkibrändi" },
				category: { localizedName: { finnish: "Maitotuotteet" } },
			},
		},
		{
			id: "item-2",
			product: {
				ean: "6410405176708",
				localizedName: { finnish: "Tuote ilman hintaa" },
			},
		},
	],
};
