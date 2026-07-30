# Packaging hygiene: version drift, missing shebang, unwired script

Labels: `maintenance`, `priority:low`

Status: read from code and manifests. Small, independent, low risk.

## Version is declared in three places, two of which can drift

- `package.json` has **no** `version` field at all.
- `.claude-plugin/plugin.json` says `"version": "0.2.0"`.
- `src/index.ts:30` hardcodes `version: "0.2.0"` in the `McpServer` constructor.

The MCP server version is what clients see during initialisation, so a stale value there
is a real, if minor, correctness problem. Nothing keeps the two `0.2.0` literals in sync.

Fix: add `"version"` to `package.json`, treat it as the single source, and read it in
`src/index.ts`:

```ts
import pkg from "../package.json" with { type: "json" };
// ...
new McpServer({ name: "mcp-ruoka", version: pkg.version, ... });
```

Verify this survives bundling if #11 moves to running `dist/index.js`; an import
attribute for JSON should inline, but confirm rather than assume.

`plugin.json` is read by the Claude Code plugin loader and cannot import from
`package.json`, so it stays duplicated. Either accept it with a comment or add a check in
CI (#8) that the two agree. A one-line comparison in CI is cheap and catches the drift at
the point it happens.

## `bin` entry has no shebang

`package.json` declares:

```json
"bin": { "mcp-ruoka": "src/index.ts" }
```

`src/index.ts` starts with `import { randomUUID, ... }`, no shebang. If the package is
ever linked or installed globally, the generated executable is handed to the shell without
an interpreter line and fails.

Either add `#!/usr/bin/env bun` as the first line of `src/index.ts`, or drop the `bin`
entry if CLI installation is not intended. Given `.mcp.json` invokes
`bun run ${CLAUDE_PLUGIN_ROOT}/src/index.ts --stdio` directly, the `bin` entry appears to
be unused, so removing it is the simpler correct answer. Confirm nothing depends on it
first.

Note the package is `"private": true`, so this is only reachable via `bun link` or a
direct install from git, not from a registry.

## `scripts/extract-skaupat-hash.ts` is unwired

The script is useful for debugging the S-Kaupat persisted-query hashes, and its logic is
duplicated in `src/browser/s-kaupat.ts:19` (`extractHashes`). Two problems:

- No npm script points at it, so it is discoverable only by browsing the directory. Add
  `"extract-hashes": "bun run scripts/extract-skaupat-hash.ts"`.
- It only targets `RemoteFilteredProducts` (`TARGET_OPS`, line 10), while the server also
  needs `RemoteStoreSearch` (`s-kaupat.ts:365`). So the debugging tool cannot diagnose
  half of what the server depends on. Extend it, or better, have it call the exported
  `extractHashes` from the server module so the two cannot diverge.

It also uses `console.log` (lines 50, 54), which `CLAUDE.md` forbids in favour of pino.
Defensible for a standalone CLI script whose output is meant for a human on stdout, but
worth an explicit exemption note in `CLAUDE.md` rather than a silent inconsistency, since
the rule exists to protect the stdio MCP transport and this script is not part of it.

## K-Ruoka `totalCount` is not the API total

`src/browser/k-ruoka.ts:208` returns `totalCount: products.length`, so it always equals
the returned page size and never the real match count. S-Kaupat returns the true total
(`s-kaupat.ts:269`) and Alko uses `@odata.count` (`alko.ts:217`). The field means
different things per chain, which is misleading to a model consuming the JSON.

Either extract the real total from the K-Ruoka response if it is available, or document
in the `SearchResult` type that `totalCount` is best-effort per chain. Do not leave the
three inconsistent without a note.
