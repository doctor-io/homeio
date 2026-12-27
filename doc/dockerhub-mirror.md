# Docker Hub mirror (maintainer setup)

Homeio's canonical container stays at `ghcr.io/doctor-io/homeio`. The optional Docker Hub mirror copies the already-built stable multi-platform image: no second build, no change to the existing release workflow or Compose installation. It is intentionally disabled by default.

## One-time setup

1. Create a public repository named `homeio` in a Docker Hub namespace you control. Do not use any existing unrelated image named Homeio.
2. In GitHub → Settings → Secrets and variables → Actions, set variables:
   - `DOCKERHUB_REPOSITORY`: your actual namespace followed by `/homeio` (not a URL).
   - `DOCKERHUB_USERNAME`: an account authorized to push to that repository.
3. Create a Docker Hub access token authorized to read/write the target repository, without delete permission; store it as the GitHub Actions secret `DOCKERHUB_TOKEN`. Never paste the token into source, logs, or chats.
4. Once this workflow is merged into main, run Actions → Docker Hub mirror → Run workflow on main with **dry_run** checked. It reads the stable GitHub release and validates both architectures and the matching GHCR index without signing in to Docker Hub or publishing.
5. Only after reviewing the dry run and approving publication, set the Actions variable `DOCKERHUB_MIRROR_ENABLED` to `true`. Run once on main with **dry_run** unchecked to publish the current release. Subsequent successful main-branch CI push runs sync it automatically. Pre-releases and beta tags do not trigger the mirror.

The job publishes the version tag first, checks that the index digest equals the GHCR source, and only then promotes `latest` if GHCR latest still matches. If publishing fails, the separate mirror workflow fails visibly without changing the existing GHCR release. Retry with a manual run after fixing the reported problem. Turning the opt-in variable off stops future automatic publications (it does not remove existing images or cancel an in-progress job).

## Docker Hub description

**Homeio — your home server as a web desktop**

Manage Docker apps, files, storage and backups on a Linux home server.

- Website: https://homeio.app/
- Source and issue tracker: https://github.com/doctor-io/homeio
- Installation instructions: https://homeio.app/install
- Live demo: https://demo.homeio.app/
- License: AGPL-3.0
- Linux AMD64 and ARM64.

Use the installation instructions rather than launching a single container: Homeio's Docker Compose setup includes PostgreSQL and needs access to manage host Docker containers. The Docker Hub listing is an additional distribution channel, not a new install method.

## Validation after the first publish

Inspect the mirrored version and latest indexes with `docker buildx imagetools inspect`; both should match the GHCR index digest. Check each architecture, then perform an isolated Compose smoke test (with telemetry off) using the mirror image before making it a recommended install path.

See [Docker's cross-registry copy documentation](https://docs.docker.com/build/ci/github-actions/copy-image-registries/).
