// Synthetic fixture shaped to match AlkoProductSchema / ProductSearchResponseSchema
// as of 2026-07-30. Not captured from live traffic (no network access from this
// environment) — hand-built from the schema definitions in alko.ts. Update this
// alongside the schema if the real API shape is ever confirmed to differ.
export const alkoSearchResponseFixture = {
	"@odata.count": 2,
	value: [
		{
			id: "123456",
			name: "Example Red Wine 750ml",
			price: 12.9,
			abv: 13.5,
			volume: 0.75,
			countryName: "Ranska",
			productGroupName: ["Punaviinit", "Viinit"],
			storeId: ["001", "002"],
		},
		{
			id: "789012",
			name: "Example Beer 4-pack",
			price: 8.5,
			abv: null,
			volume: null,
			countryName: null,
			productGroupName: [],
			storeId: [],
		},
	],
};
