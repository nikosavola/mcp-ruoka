# Shutdown drops in-flight requests and can hang past the container kill timeout

Labels: `reliability`, `devops`, `priority:high`

Status: read from code.

## Summary

`handleShutdown` (`src/browser/session.ts:174`) closes the browser and exits
immediately. It does not stop the HTTP server, does not wait for in-flight requests, and
has no timeout on `context.close()`.

```ts
function handleShutdown() {
	shutdown().finally(() => process.exit(0));
}
process.on("SIGINT", handleShutdown);
process.on("SIGTERM", handleShutdown);
```

## Problems

**In-flight requests are dropped.** The `Bun.serve` instance is never stopped and its
handle is not retained (`src/index.ts:282`). On SIGTERM the process exits while requests
are mid-flight. On Fly.io every deploy sends SIGTERM, so each deploy fails whatever
requests are open. A product search that is mid-`page.evaluate` is exactly the slow case
most likely to be open.

**Shutdown can hang indefinitely.** `shutdown()` awaits `page.close()` and
`context.close()` with no timeout, and unlike `resetSession` it does not swallow errors
(`session.ts:162-172`, compare `session.ts:145` which uses `.catch(() => {})`). A
Chromium process wedged mid-navigation means `process.exit(0)` is never reached, so
SIGTERM is effectively ignored and the runtime escalates to SIGKILL.

**The kill window is short.** `fly.example.toml` sets no `kill_timeout`, and the Fly
default is 5 seconds. A browser context that needs longer gets killed regardless.

**Double signal is unhandled.** Two SIGTERMs run `shutdown()` twice concurrently, which
is the same double-close pattern as #4.

## Fix

Retain the server handle and drain in order:

```ts
const server = Bun.serve({ /* ... */ });

let shuttingDown = false;
async function handleShutdown(signal: string) {
	if (shuttingDown) return;
	shuttingDown = true;
	logger.info({ signal }, "Shutting down");

	await server.stop(false); // stop accepting, let in-flight finish
	for (const [, entry] of transports) entry.transport.close?.();
	await Promise.race([closeBrowser(), Bun.sleep(SHUTDOWN_TIMEOUT_MS)]);
	process.exit(0);
}
```

Points to get right:

- `server.stop(false)` waits for in-flight requests; `stop(true)` force-closes. Use
  `false`, with an overall deadline so a stuck request cannot block forever.
- Race the browser close against a timeout so a wedged Chromium cannot prevent exit.
- Wrap the close calls in `.catch()` the way `resetSession` already does.
- Clear the session-expiry `setInterval` (`src/index.ts:75`) so it cannot fire during
  shutdown. It is currently never cleared, which also leaks in tests that import the
  module.
- Guard against re-entry.

Set an explicit `kill_timeout` in `fly.example.toml` slightly above the internal
shutdown deadline, so the app finishes first:

```toml
kill_signal = 'SIGTERM'
kill_timeout = '20s'
```

Ownership note: shutdown currently lives in `src/browser/session.ts`, which registers
process-level signal handlers as an import side effect. That is the wrong layer, since
the browser module cannot see the HTTP server. Move signal handling to `src/index.ts`
and export a plain `closeBrowser()` from the session module.

## Verification

Start the server, open a slow request, send SIGTERM, assert the request completes with a
normal response and the process exits within the deadline. Also assert exit still
happens when the browser close is stubbed to hang.
