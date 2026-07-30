# Chromium launches without container-safe flags on a 1GB Fly VM

Labels: `reliability`, `performance`, `devops`, `priority:high`

Status: read from code and config.

## Summary

`launch()` (`src/browser/session.ts:36`) passes no Chromium arguments:

```ts
context = await chromium.launchPersistentContext(dataDir, {
	headless: true,
	userAgent: "...",
	locale: "fi-FI",
});
```

`fly.example.toml` provisions `memory = '1gb'`, `cpus = 1`, shared CPU. Headless Chromium
in a container with default settings is a known crash source in that envelope.

## Problems

**`/dev/shm` is 64MB by default in Docker.** Chromium uses shared memory for renderer
IPC and crashes when it runs out. `--disable-dev-shm-usage` redirects that to `/tmp`.
This is the single most common cause of "Target closed" in containerised Chromium, and
`isBrowserDead` already matches on `target closed` (`session.ts:26`), which suggests the
symptom has been seen.

**A crash is expensive here.** `isBrowserDead` triggers `resetSession()`, which wipes
`dataDir` and discards the Cloudflare clearance cookies that the whole K-Ruoka path
depends on (`session.ts:114`). So an OOM in a renderer costs a full re-solve of the
Cloudflare challenge, not just a relaunch.

**No resource blocking.** Navigation loads the full K-Ruoka and S-Kaupat pages including
images, fonts, media, and stylesheets. None of it is needed: the pages exist only to
obtain Cloudflare cookies (`session.ts:114`) and to observe GraphQL request URLs
(`s-kaupat.ts:31`). This is wasted memory, bandwidth, and startup latency on every
launch and every reset.

## Fix

Add flags appropriate to a single-tenant container:

```ts
const CHROMIUM_ARGS = [
	"--disable-dev-shm-usage",
	"--disable-gpu",
	"--no-zygote",
	"--disable-background-timer-throttling",
	"--disable-backgrounding-occluded-windows",
	"--disable-renderer-backgrounding",
	"--disable-extensions",
];
```

Notes on choices:

- Do **not** add `--no-sandbox` reflexively. It is often cargo-culted alongside the
  above. Prefer running as a non-root user with the sandbox intact (#11). Only add it if
  the sandbox genuinely cannot work in the target runtime, and record why.
- The three `--disable-*backgrounding*` flags matter because the process is idle between
  MCP calls and Fly is configured with `auto_stop_machines = 'suspend'`. Throttled timers
  in a backgrounded renderer interact badly with suspend/resume.
- `--no-zygote` reduces process count, which helps on a 1-CPU VM.

Block unneeded resource types at the context level rather than per page, since the
context is reused:

```ts
await context.route("**/*", (route) => {
	const type = route.request().resourceType();
	if (type === "image" || type === "font" || type === "media") return route.abort();
	return route.continue();
});
```

Be careful with `stylesheet` and `script`. The Cloudflare challenge and the S-Kaupat
Apollo client both need JavaScript, and blocking CSS can change what the S-Kaupat
"Näytä lisää" button check sees (`s-kaupat.ts:74-75`). Start with images, fonts, and
media only, and confirm both flows still work before widening.

This route also interacts with the existing `page.route` in `extractHashes`
(`s-kaupat.ts:31`). Verify handler precedence rather than assuming both apply.

## Memory sizing

Re-check whether 1GB is enough after the above. If Chromium still gets OOM-killed,
raising Fly to 2GB is cheaper than debugging intermittent resets. Add a note to
`fly.example.toml` either way, since the current value reads as deliberate when it may
just be the default.

## Verification

Run the container with `--shm-size=64m` to match Docker defaults and exercise repeated
searches, asserting no `Target closed`. Measure resident memory and navigation time
before and after resource blocking.
