FROM oven/bun:1.3.14-debian
WORKDIR /app

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src
COPY logo.png ./

# Chromium's system libs need root for apt; the browser binary download does not,
# so it happens later as the `bun` user to keep it out of the root-owned image.
RUN bunx playwright install-deps chromium \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p "$PLAYWRIGHT_BROWSERS_PATH" \
 && chown bun:bun /app "$PLAYWRIGHT_BROWSERS_PATH"

USER bun
RUN bunx playwright install chromium

EXPOSE 3001
CMD ["bun", "run", "src/index.ts"]
