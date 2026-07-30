# Build and publish the Docker image to ghcr.io from GitHub Actions

Labels: `devops`, `priority:high`

Status: no image is published today. Deployment implies a local `docker build` or a Fly
remote builder.

## Summary

Add a workflow that builds the image and pushes it to
`ghcr.io/p18a/mcp-ruoka`, with layer caching and sensible tags. This also makes
`fly deploy --image` possible instead of rebuilding on every deploy, which matters
because the image installs Chromium.

## Proposed workflow

`.github/workflows/publish.yml`:

```yaml
name: Publish image
on:
  push:
    branches: [main]
    tags: ['v*']
  workflow_dispatch:

permissions:
  contents: read
  packages: write

concurrency:
  group: publish-${{ github.ref }}
  cancel-in-progress: false

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: docker/setup-buildx-action@v3

      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - id: meta
        uses: docker/metadata-action@v5
        with:
          images: ghcr.io/${{ github.repository }}
          tags: |
            type=ref,event=branch
            type=semver,pattern={{version}}
            type=semver,pattern={{major}}.{{minor}}
            type=sha,format=long
            type=raw,value=latest,enable={{is_default_branch}}

      - uses: docker/build-push-action@v6
        with:
          context: .
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          labels: ${{ steps.meta.outputs.labels }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
          provenance: true
```

## Notes

**`packages: write` is required** and `GITHUB_TOKEN` is sufficient; no PAT needed for
pushing to the repo's own package namespace.

**`cache-from/to: type=gha`** matters a lot here. The Chromium install step is the
expensive layer. Without caching, every push pays for it. Note the GitHub Actions cache
has a 10GB per-repo limit and this image is large, so watch for cache thrashing and
consider `mode=min` if evictions become a problem.

**Package visibility.** New GHCR packages default to private. If the image should be
pullable without auth, that has to be changed once in the repo's package settings after
the first successful push. It is not settable from the workflow.

**`provenance: true`** attaches build attestations. Harmless, and useful if the image is
ever consumed elsewhere. Add `sbom: true` if wanted.

**Add a build-only job on PRs.** Same `build-push-action` with `push: false`, so a PR
that breaks the Dockerfile fails before merge. Cheap given the shared cache. Could live
in the #8 CI workflow instead.

## Open questions to settle before implementing

**Is arm64 wanted?** Fly `primary_region = 'arn'` with `cpu_kind = 'shared'` is amd64, so
probably not. Multi-arch via QEMU would roughly double build time, and the Chromium and
apt steps are the slowest part, so `platforms: linux/amd64,linux/arm64` is a real cost.
Recommend amd64 only until there is a concrete arm64 consumer. Add explicit
`platforms: linux/amd64` so the intent is recorded.

**Should the Playwright browser install move to the build stage?** Currently
`RUN bunx playwright install --with-deps chromium` runs in the final stage
(`Dockerfile:13`), so it is baked into the published image, which is correct for runtime
but makes the image large and runs apt as root at build time. Worth resolving alongside
#11, since that issue restructures the stages. The published image must not download a
browser at container start.

## Depends on

#11. Publishing the Dockerfile as it stands would ship an image that runs as root with
`NODE_ENV` unset, so #11 should land first or in the same change.
