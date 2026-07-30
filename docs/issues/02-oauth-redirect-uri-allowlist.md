# Validate OAuth redirect_uri against a registered allowlist

Labels: `security`, `priority:medium`

Status: read from code, not exploited.

## Summary

`handleAuthorize` (`src/index.ts:140`) accepts any `redirect_uri` and issues a 302 to it.
RFC 6749 3.1.2 requires the authorization server to compare `redirect_uri` against
values registered for the client.

## Severity framing

This is spec compliance and defence in depth, not a critical open redirect. Exploitation
requires a valid `client_id`, which here is `OAUTH_CLIENT_ID`, a 32-byte random secret
(`.env.example` suggests `openssl rand -hex 32`). `isKnownClientId` rejects unknown ids
before a code is minted, so an attacker without the id gets a 401.

The honest framing: if `client_id` ever leaks, this becomes an authorization-code
exfiltration path. `client_id` is not treated as a secret in OAuth generally, and it
travels in query strings and browser history, so leaking is a realistic assumption.
PKCE does not help here because an attacker driving the `/authorize` call chooses the
verifier themselves.

## Detail

```ts
const redirectUri = url.searchParams.get("redirect_uri");
// ... only checked for presence
const redirect = new URL(redirectUri);
redirect.searchParams.set("code", code);
return Response.redirect(redirect.toString(), 302);
```

`exchangeAuthCode` does bind the code to the stored `redirectUri` (`src/auth.ts:78`),
which stops a code minted for one URI being redeemed against another. It does not stop
the code being delivered to an attacker-chosen URI in the first place.

Secondary: `new URL(redirectUri)` throws on a malformed value, which reaches the same
unhandled-throw path as #1.

## Fix

Add an allowlist, read once at startup:

```ts
const redirectUris = new Set(
	(process.env.OAUTH_REDIRECT_URIS ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean),
);
```

Reject with `invalid_request` when the value is absent from the set. Compare exact
strings; do not prefix-match, since `https://good.example/` prefix-matches
`https://good.example.evil.com/` under naive checks.

For claude.ai the registered value is its published callback URL. Document it in
`.env.example` alongside the existing OAuth vars.

If the set is empty while OAuth is enabled, log a warning at startup and refuse
`/authorize` rather than defaulting to permissive. `client_credentials` and
`refresh_token` grants are unaffected, so a deployment using only those keeps working.

## Verification

Unit tests over `handleAuthorize`: allowed URI gets a 302 with `code` and `state`;
non-allowlisted URI gets 400; malformed URI gets 400 rather than throwing. Requires #9.
