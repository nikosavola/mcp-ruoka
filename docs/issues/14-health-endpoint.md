# Add a health endpoint and wire it to Docker and Fly checks

Labels: `devops`, `observability`, `priority:medium`

Status: read from code and config.

## Summary

The server exposes only `/mcp` and `/logo.png` (`src/index.ts:295-296`). Everything else
404s. There is no way to ask whether the process is up, and more importantly no way to ask
whether the browser it depends on is alive.

Consequences:

- `fly.example.toml` has no `[[http_service.checks]]`, so Fly only knows whether the TCP
  port is open. A process with a dead Chromium and a wiped profile still looks healthy.
- The Dockerfile has no `HEALTHCHECK`.
- Diagnosing a stuck deployment means reading logs.

## Proposed endpoint

`GET /healthz`, unauthenticated, returning 200 when the process can serve and 503 when it
cannot:

```json
{
  "status": "ok",
  "uptimeSeconds": 1234,
  "browser": { "launched": true, "pageOpen": true, "buildNumber": "30227" },
  "sessions": 2
}
```

Design points:

**Keep it cheap and non-mutating.** It must not call `getPage()`, because that navigates
and can trigger the Cloudflare path, and it must never call `resetSession()`. Report
observed state only. A health check that repairs things makes outages harder to see.
This requires small read-only accessors on the session module, which currently exposes
no way to inspect state without initialising it.

**Do not require auth on it.** Fly and Docker checks would otherwise need a token. It
must therefore leak nothing sensitive: no data dir paths, no cookies, no token
material. The build number and boolean liveness flags are fine.

**Decide what "unhealthy" means.** Returning 503 whenever the browser is down will make
Fly restart the machine, which may be right, but note the browser is lazily initialised
and pre-warm failures are deliberately non-fatal (`src/index.ts:316-324`). A freshly
started machine that has not warmed up yet must not report 503 and get killed in a loop.
Suggest: 200 while the process is accepting requests, and report browser state as a field
rather than as the overall status. Add a separate `/readyz` if a stricter gate is wanted.
Getting this backwards produces a restart loop, so it deserves an explicit decision.

## Wiring

`Dockerfile`:

```dockerfile
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD bun -e "fetch('http://localhost:3001/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
```

The `--start-period` matters: the browser install and first launch are slow, and a short
start period marks a healthy container unhealthy during warmup.

`fly.example.toml`:

```toml
[[http_service.checks]]
  interval = '30s'
  timeout = '5s'
  grace_period = '60s'
  method = 'GET'
  path = '/healthz'
```

Note the interaction with `auto_stop_machines = 'suspend'` and
`min_machines_running = 0`: health checks generate traffic, which can keep a machine from
suspending and defeat the point of scale-to-zero. Check whether Fly counts check requests
as activity before enabling this, otherwise the cost profile changes.

## Related

Depends on #11, which restructures the Dockerfile this issue adds a `HEALTHCHECK` to.
See also #5 for shutdown behaviour, which health checks should observe correctly during a
drain.
