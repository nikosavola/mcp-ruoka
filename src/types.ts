export type Chain = "k-ruoka" | "s-kaupat" | "alko";

export interface Product {
	name: string;
	price: number | null;
	unitPrice: string | null;
	id: string;
	imageUrl: string | null;
	brand: string | null;
	category: string | null;
	abv?: number | null;
}

export interface Store {
	id: string;
	name: string;
	chain: Chain;
	location: string;
}

export interface SearchResult {
	products: Product[];
	// Best-effort per chain, not a uniform match count: S-Kaupat and Alko
	// report the real API total, but K-Ruoka's search response has no total
	// field, so its totalCount just equals products.length (the page size).
	totalCount: number;
	query: string;
	storeId: string | null;
	chain: Chain;
}
