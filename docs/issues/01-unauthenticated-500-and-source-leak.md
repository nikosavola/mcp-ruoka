# Unauthenticated request can crash auth check and leak source code in the 500 response

Labels: `security`, `bug`, `priority:critical`

Status: **reproduced locally** (Bun v1.3.14).

## Summary

Two independent defects chain into a pre-auth information disclosure on the public
`/mcp` endpoint:

1. `checkAuth` in `src/index.ts:100` guards `timingSafeEqual` with a **string**-length
   check but passes **byte** buffers. A 32-character token containing multi-byte
   characters passes the guard and makes `timingSafeEqual` throw `RangeError`.
2. `Bun.serve` runs in development mode unless `NODE_ENV=production`. The Dockerfile
   never sets it, so the resulting 500 page embeds the error message and surrounding
   source lines.

No credentials are needed to trigger either.

## Detail

`src/index.ts:100-105`:

```ts
if (
	authToken &&
	token.length === authToken.length &&
	timingSafeEqual(Buffer.from(token), Buffer.from(authToken))
) {
```

`token.length` counts UTF-16 code units; `Buffer.from(token).length` counts UTF-8
bytes. For a 32-char ASCII `MCP_AUTH_TOKEN`, a Bearer value of 32 raw `0xE9` bytes
decodes to a 32-char string of 64 bytes. The length guard passes, the byte lengths
differ, and `timingSafeEqual` throws.

`checkAuth` is called before any routing or session handling, so the throw escapes
`fetch` directly. There is no top-level try/catch and no `error()` handler on
`Bun.serve` (`src/index.ts:282`).

The same string-vs-byte-length pattern appears in `src/auth.ts`:

- `isKnownClientId` (line 17)
- `validateClientCredentials` (line 23)
- `verifyJwt` (line 131)

**`verifyJwt` is a second unauthenticated path to the same crash, also reproduced.** It
does not depend on the length of `MCP_AUTH_TOKEN`, only on `oauthEnabled` being true
(reached via `validateAccessToken` at `src/index.ts:107`). The signature segment is
attacker-controlled (`token.slice(dot2 + 1)`), while `expected` is always a 43-character
base64url SHA-256 digest. A Bearer value of `h.p.` followed by 43 multi-byte characters
passes the character-length guard at 43 == 43 and throws at 86 bytes vs 43:

```
attacker sig char len: 43 byte len: 86
expected len (chars): 43 sig len (chars): 43
RESULT: THROWS Input buffers must have the same byte length
```

So there are two independent triggers, and the OAuth one needs no knowledge of the static
token at all. Fix all four comparison sites together.

## Reproduction

Raw socket is required because `fetch` rejects non-ASCII header values.

```ts
import { timingSafeEqual } from "node:crypto";
const authToken = "0123456789abcdef0123456789abcdef"; // 32 ASCII chars

function checkAuth(req: Request): boolean {
	const header = req.headers.get("authorization");
	if (!header?.startsWith("Bearer ")) return false;
	const token = header.slice(7);
	if (token.length === authToken.length &&
	    timingSafeEqual(Buffer.from(token), Buffer.from(authToken))) return true;
	return false;
}

const server = Bun.serve({
	port: 0,
	fetch(req) { return checkAuth(req) ? new Response("ok") : new Response(null, { status: 401 }); },
});

const req = Buffer.concat([
	Buffer.from("GET /mcp HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer "),
	Buffer.alloc(32, 0xe9),
	Buffer.from("\r\nConnection: close\r\n\r\n"),
]);
// write req to a socket on server.port
```

Observed:

```
RangeError: Input buffers must have the same byte length
 code: "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH"
HTTP/1.1 500 Internal Server Error
leaks source/error? true
```

The response body is a Bun fallback HTML page with a `__bunfallback` payload. Decoding
its base64 yields the error message and the source lines of the throwing function.

Confirmed separately: setting `NODE_ENV=production` reduces the same 500 body to
`Something went wrong!` with no source content. So fix (b) below is sufficient to close
the disclosure; (c) is defence in depth.

## Fix

All three parts, since (a) alone leaves the leak class open for any other throw:

**(a) Compare digests, not raw buffers.** Fixed-size output removes the length problem
entirely and keeps the comparison constant-time.

```ts
import { createHash, timingSafeEqual } from "node:crypto";

function secureEquals(a: string, b: string): boolean {
	const ha = createHash("sha256").update(a, "utf8").digest();
	const hb = createHash("sha256").update(b, "utf8").digest();
	return timingSafeEqual(ha, hb);
}
```

Apply in `checkAuth`, `isKnownClientId`, `validateClientCredentials`, and `verifyJwt`.
Drop the now-redundant length pre-checks.

**(b) Set `NODE_ENV=production` in the Dockerfile.** See #11.

**(c) Add an `error()` handler to `Bun.serve` and a try/catch in `fetch`**, so an
unexpected throw logs via pino and returns an opaque 500 regardless of `NODE_ENV`:

```ts
Bun.serve({
	// ...
	error(err) {
		logger.error({ err }, "Unhandled request error");
		return new Response("Internal Server Error", { status: 500 });
	},
});
```

Note `handleMcp` also calls `await req.json()` (`src/index.ts:239`) without a try/catch,
so a malformed POST body is a second path into the same handler.

## Verification

- Unit test asserting `checkAuth` returns `false` (not throws) for a multi-byte Bearer
  value of matching character length. Requires #9.
- Unit tests for the `auth.ts` comparisons with non-ASCII input.
- Assert the 500 body contains no `__bunfallback` marker.
