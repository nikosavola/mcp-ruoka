import { beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

// auth.ts reads OAUTH_CLIENT_ID / OAUTH_CLIENT_SECRET / OAUTH_REDIRECT_URIS at
// module load to compute `oauthEnabled` and the redirect allowlist. Setting env
// vars here and importing dynamically (rather than a static top-level import)
// is the only way to control which branch the module loads into — a static
// import would run before this file's code executes and could pick up whatever
// (or nothing) another test file already set.
//
// bun test shares one module registry across all test files in a run, so this
// file must be the only one importing auth.ts, and this must be its first
// import anywhere in the run.
process.env.OAUTH_CLIENT_ID = "test-client-id";
process.env.OAUTH_CLIENT_SECRET = "test-client-secret";
process.env.OAUTH_REDIRECT_URIS = "https://good.example/,https://second.example/callback";

const auth = await import("./auth.ts");

const REDIRECT_URI = "https://good.example/";
const CLIENT_ID = "test-client-id";

function pkcePair(verifier: string) {
	const challenge = createHash("sha256").update(verifier).digest("base64url");
	return { verifier, challenge };
}

beforeAll(() => {
	// Canary: confirm OAuth is actually enabled in this module instance, not
	// silently disabled (which would make most tests below pass vacuously
	// because isKnownClientId/validateClientCredentials/verifyJwt all
	// short-circuit to false/null when oauthEnabled is false).
	expect(auth.oauthEnabled).toBe(true);
});

describe("env-at-load sanity (oauthEnabled must be genuinely true)", () => {
	test("a freshly issued access token validates as an access token", () => {
		const { access_token } = auth.issueAccessToken();
		expect(auth.validateAccessToken(access_token)).toBe(true);
	});

	test("a freshly issued refresh token validates as a refresh token, not an access token", () => {
		const { refresh_token } = auth.issueAccessToken();
		expect(auth.validateRefreshToken(refresh_token)).toBe(true);
		expect(auth.validateAccessToken(refresh_token)).toBe(false);
	});
});

describe("secureEquals and non-ASCII input (regression for the RangeError bug)", () => {
	// The original bug: comparing a guard on `.length` (UTF-16 code units) before
	// calling timingSafeEqual on byte buffers. Multi-byte characters make
	// Buffer.from(s).length diverge from s.length, so two strings with equal
	// *character* length can have unequal *byte* length and crash
	// timingSafeEqual with "Input buffers must have the same byte length".
	// "é" (32 or 43 of them) reproduces exactly that: 1 char, 2 bytes in UTF-8.
	const nonAsciiId = "é".repeat(32);
	const nonAsciiSecret = "é".repeat(43);

	test("secureEquals does not throw on matching-length non-ASCII input and returns false for unequal content", () => {
		expect(() => auth.secureEquals(nonAsciiId, "a".repeat(32))).not.toThrow();
		expect(auth.secureEquals(nonAsciiId, "a".repeat(32))).toBe(false);
	});

	test("secureEquals returns true for identical non-ASCII strings", () => {
		expect(auth.secureEquals(nonAsciiId, nonAsciiId)).toBe(true);
	});

	test("isKnownClientId does not throw on non-ASCII input of matching character length to the real client id", () => {
		// Real client id is 13 chars; pad the non-ASCII probe to match length exactly.
		const probe = "é".repeat(CLIENT_ID.length);
		expect(() => auth.isKnownClientId(probe)).not.toThrow();
		expect(auth.isKnownClientId(probe)).toBe(false);
	});

	test("validateClientCredentials does not throw on non-ASCII id/secret of matching length", () => {
		expect(() => auth.validateClientCredentials(nonAsciiId, nonAsciiSecret)).not.toThrow();
		expect(auth.validateClientCredentials(nonAsciiId, nonAsciiSecret)).toBe(false);
	});

	test("validateAccessToken does not throw on a non-ASCII Bearer-shaped token", () => {
		const fakeToken = `${"é".repeat(32)}.${"é".repeat(32)}.${"é".repeat(43)}`;
		expect(() => auth.validateAccessToken(fakeToken)).not.toThrow();
		expect(auth.validateAccessToken(fakeToken)).toBe(false);
	});

	test("validateRefreshToken does not throw on a non-ASCII Bearer-shaped token", () => {
		const fakeToken = `${"é".repeat(32)}.${"é".repeat(32)}.${"é".repeat(43)}`;
		expect(() => auth.validateRefreshToken(fakeToken)).not.toThrow();
		expect(auth.validateRefreshToken(fakeToken)).toBe(false);
	});

	test("exchangeAuthCode's PKCE compare does not throw on a non-ASCII code_verifier", () => {
		// codeChallenge is attacker-supplied at /authorize and never validated as
		// base64url, so a non-ASCII challenge must reach secureEquals without
		// throwing. To actually exercise that compare (not the earlier
		// redirectUri/clientId/expiry guards), redirectUri and clientId must match.
		const code = auth.createAuthCode({
			codeChallenge: "é".repeat(43),
			codeChallengeMethod: "S256",
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});
		expect(() =>
			auth.exchangeAuthCode({
				code,
				codeVerifier: "é".repeat(32),
				redirectUri: REDIRECT_URI,
				clientId: CLIENT_ID,
			}),
		).not.toThrow();
	});
});

describe("PKCE createAuthCode / exchangeAuthCode", () => {
	test("S256 happy path issues a token", () => {
		const { verifier, challenge } = pkcePair("correct-horse-battery-staple");
		const code = auth.createAuthCode({
			codeChallenge: challenge,
			codeChallengeMethod: "S256",
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});
		const result = auth.exchangeAuthCode({
			code,
			codeVerifier: verifier,
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});
		expect(result).not.toBeNull();
		expect(result?.token_type).toBe("Bearer");
	});

	test("wrong verifier fails", () => {
		const { challenge } = pkcePair("correct-horse-battery-staple");
		const code = auth.createAuthCode({
			codeChallenge: challenge,
			codeChallengeMethod: "S256",
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});
		const result = auth.exchangeAuthCode({
			code,
			codeVerifier: "wrong-verifier",
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});
		expect(result).toBeNull();
	});

	test("expired code fails", () => {
		const { verifier, challenge } = pkcePair("expiring-verifier");
		const code = auth.createAuthCode({
			codeChallenge: challenge,
			codeChallengeMethod: "S256",
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});

		const realNow = Date.now;
		Date.now = () => realNow() + 61_000; // CODE_TTL is 60s
		try {
			const result = auth.exchangeAuthCode({
				code,
				codeVerifier: verifier,
				redirectUri: REDIRECT_URI,
				clientId: CLIENT_ID,
			});
			expect(result).toBeNull();
		} finally {
			Date.now = realNow;
		}
	});

	test("code reuse fails the second time (exchangeAuthCode deletes on read)", () => {
		const { verifier, challenge } = pkcePair("single-use-verifier");
		const code = auth.createAuthCode({
			codeChallenge: challenge,
			codeChallengeMethod: "S256",
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});
		const first = auth.exchangeAuthCode({
			code,
			codeVerifier: verifier,
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});
		expect(first).not.toBeNull();

		const second = auth.exchangeAuthCode({
			code,
			codeVerifier: verifier,
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});
		expect(second).toBeNull();
	});

	test("mismatched redirectUri fails", () => {
		const { verifier, challenge } = pkcePair("verifier-a");
		const code = auth.createAuthCode({
			codeChallenge: challenge,
			codeChallengeMethod: "S256",
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});
		const result = auth.exchangeAuthCode({
			code,
			codeVerifier: verifier,
			redirectUri: "https://second.example/callback",
			clientId: CLIENT_ID,
		});
		expect(result).toBeNull();
	});

	test("mismatched clientId fails", () => {
		const { verifier, challenge } = pkcePair("verifier-b");
		const code = auth.createAuthCode({
			codeChallenge: challenge,
			codeChallengeMethod: "S256",
			redirectUri: REDIRECT_URI,
			clientId: CLIENT_ID,
		});
		const result = auth.exchangeAuthCode({
			code,
			codeVerifier: verifier,
			redirectUri: REDIRECT_URI,
			clientId: "some-other-client",
		});
		expect(result).toBeNull();
	});

	test("MAX_AUTH_CODES cap: the 101st pending code is rejected", () => {
		const codes: Array<{ code: string; verifier: string }> = [];
		for (let i = 0; i < 100; i++) {
			const { verifier, challenge } = pkcePair(`cap-verifier-${i}`);
			const code = auth.createAuthCode({
				codeChallenge: challenge,
				codeChallengeMethod: "S256",
				redirectUri: REDIRECT_URI,
				clientId: CLIENT_ID,
			});
			codes.push({ code, verifier });
		}

		expect(() =>
			auth.createAuthCode({
				codeChallenge: pkcePair("one-too-many").challenge,
				codeChallengeMethod: "S256",
				redirectUri: REDIRECT_URI,
				clientId: CLIENT_ID,
			}),
		).toThrow("Too many pending authorization codes");

		// Drain the 100 codes so later tests in this file don't inherit a full
		// map (createAuthCode's cap check runs against module-level state shared
		// across all tests in this file).
		for (const { code, verifier } of codes) {
			auth.exchangeAuthCode({
				code,
				codeVerifier: verifier,
				redirectUri: REDIRECT_URI,
				clientId: CLIENT_ID,
			});
		}
	});
});

describe("JWT signing/verification via issueAccessToken/validateAccessToken/validateRefreshToken", () => {
	test("valid access token validates", () => {
		const { access_token } = auth.issueAccessToken();
		expect(auth.validateAccessToken(access_token)).toBe(true);
	});

	test("tampered payload fails", () => {
		const { access_token } = auth.issueAccessToken();
		const parts = access_token.split(".");
		const tamperedPayload = Buffer.from(
			JSON.stringify({ sub: "attacker", exp: Math.floor(Date.now() / 1000) + 999_999 }),
		).toString("base64url");
		const tampered = `${parts[0]}.${tamperedPayload}.${parts[2]}`;
		expect(auth.validateAccessToken(tampered)).toBe(false);
	});

	test("tampered signature fails", () => {
		const { access_token } = auth.issueAccessToken();
		const parts = access_token.split(".");
		const tamperedSignature = parts[2] === "AAAA" ? "BBBB" : "AAAA";
		const tampered = `${parts[0]}.${parts[1]}.${tamperedSignature}`;
		expect(auth.validateAccessToken(tampered)).toBe(false);
	});

	test("expired exp fails", () => {
		const realNow = Date.now;
		try {
			const { access_token } = auth.issueAccessToken();
			// TOKEN_EXPIRY is 1 week; jump well past it.
			Date.now = () => realNow() + 8 * 24 * 3600 * 1000;
			expect(auth.validateAccessToken(access_token)).toBe(false);
		} finally {
			Date.now = realNow;
		}
	});

	test("a token with only one dot fails", () => {
		expect(auth.validateAccessToken("not-a-real-jwt")).toBe(false);
		expect(auth.validateAccessToken("header.payload")).toBe(false);
	});

	test("access token is rejected by validateRefreshToken", () => {
		const { access_token } = auth.issueAccessToken();
		expect(auth.validateRefreshToken(access_token)).toBe(false);
	});

	test("refresh token is rejected by validateAccessToken", () => {
		const { refresh_token } = auth.issueAccessToken();
		expect(auth.validateAccessToken(refresh_token)).toBe(false);
	});
});

describe("OAUTH_REDIRECT_URIS allowlist", () => {
	test("exact match is allowed", () => {
		expect(auth.isAllowedRedirectUri("https://good.example/")).toBe(true);
	});

	test("non-allowlisted uri is rejected", () => {
		expect(auth.isAllowedRedirectUri("https://not-listed.example/")).toBe(false);
	});

	// Prefix matching would let an attacker register "https://good.example.evil.com/"
	// and have it treated as if it were "https://good.example/".
	test("does not prefix-match a similar-looking domain", () => {
		expect(auth.isAllowedRedirectUri("https://good.example.evil.com/")).toBe(false);
	});

	test("allowlist is configured (non-empty) in this test environment", () => {
		expect(auth.redirectUriAllowlistConfigured).toBe(true);
	});
});
