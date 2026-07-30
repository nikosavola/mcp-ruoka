# Dockerfile hardening: root user, NODE_ENV, unused build output, dead layers

Labels: `devops`, `security`, `priority:high`

Status: read from the Dockerfile.

## Current state

```dockerfile
FROM oven/bun:1-debian AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY . .

FROM oven/bun:1-debian
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./
COPY --from=build /app/src ./src
COPY --from=build /app/logo.png ./
RUN bunx playwright install --with-deps chromium
EXPOSE 3001
CMD ["bun", "run", "src/index.ts"]
```

## Problems

**`NODE_ENV` is unset, so Bun runs in development mode.** This is what turns any
unhandled request error into a 500 page containing source code. Confirmed as part of #1:
with `NODE_ENV=production` the same error yields `Something went wrong!` instead. This is
the highest-value line in this issue.

**Runs as root.** `oven/bun` images ship a `bun` user, unused here. Root plus headless
Chromium is a poor combination, and it is the reason `--no-sandbox` tends to get added as
a workaround (see #6). Switch to a non-root user and keep the Chromium sandbox.

Ordering matters: `playwright install` writes browsers to `$HOME/.cache/ms-playwright`,
so the install must run as the same user that runs the app, or `PLAYWRIGHT_BROWSERS_PATH`
must point at a shared location with appropriate ownership. `--with-deps` needs root for
apt, so split it: apt deps as root, browser download as the target user.

**`CMD` ignores the build output.** `bun run build` bundles to `dist/`, and
`package.json` has `"start": "bun run dist/index.js"`, but the image runs
`src/index.ts` directly. So the build script is dead code in production and the image
carries the whole `src` tree. Either build in the image and run `dist/`, or drop the
pretence and document that the source is run directly. Building is preferable: it is
faster to start and shrinks what ships.

**`COPY . .` in the build stage does nothing.** Nothing after it in that stage consumes
it, and the final stage copies specific paths from `/app`. It only pulls the whole repo,
including `example.png` and `example2.png` (about 560KB), into the build cache and busts
that layer on every file change. Remove it, or replace it with the build step above.

**`--production` drops devDependencies, including `typescript`.** Fine while `CMD` runs
`src/index.ts` under Bun, which strips types without typechecking. But it breaks if the
image is ever expected to build. If the build moves into the image, install without
`--production` in the build stage and copy only the bundle forward.

**Floating base tag.** `oven/bun:1-debian` moves. Pin to a specific version and keep it in
sync with the CI pin from #8. Digest-pinning is stronger if reproducibility is wanted.

**No apt cleanup.** `--with-deps` runs apt-get and leaves `/var/lib/apt/lists` in the
layer. Clean up in the same `RUN`.

**No `HEALTHCHECK`.** Explicitly out of scope here, since there is no endpoint to check
against yet. #14 adds both the endpoint and the `HEALTHCHECK` line on top of this issue's
Dockerfile. This issue does not depend on #14.

## Sketch

```dockerfile
FROM oven/bun:1.3.14-debian AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY src ./src
COPY tsconfig.json ./
RUN bun run build

FROM oven/bun:1.3.14-debian
WORKDIR /app
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production \
 && bunx playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* \
 && chown -R bun:bun /ms-playwright

COPY --from=build /app/dist ./dist
COPY logo.png ./

USER bun
EXPOSE 3001
CMD ["bun", "run", "dist/index.js"]
```

Verify before adopting:

- `logo.png` is read at runtime relative to `import.meta.dirname/..`
  (`src/index.ts:24`). Bundling to `dist/index.js` changes that resolution, so the logo
  path must be checked or the asset inlined at build time. This is easy to get wrong and
  will fail at startup, not at build.
- The browser downloads to `/ms-playwright` and is readable by `bun`.
- Chromium runs with the sandbox intact as non-root; if not, find out why before
  reaching for `--no-sandbox`.

## Verification

Build, run with `--shm-size=64m` as non-root, and confirm a real search works end to
end. Then confirm a forced error returns an opaque 500 with no source content.

## Related

#10 publishes this image, #6 covers the Chromium flags, #14 adds the health endpoint.
