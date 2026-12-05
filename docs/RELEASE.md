# Release Process & Recovery Guide (`v0.5.0`)

## Pre-Release Verification

1. Verify `package.json`, all `packages/*/package.json`, and `package-lock.json` share the exact target SemVer (`X.Y.Z`, no leading zeros) and zero unpinned `^`/`~`/`*` dependencies:
   ```bash
   node scripts/verify-release-version.mjs --check-sync
   node scripts/test-release-guards.mjs
   ```
2. Verify all PRs (`#1 -> #2 -> #3`) are merged into `main` in dependency order and hosted CI on `main` is green.
3. Obtain explicit maintainer authorization before pushing a production tag (`v0.5.0`) or publishing to npm / VS Code Marketplace / Open VSX.

## Automated Release Workflow (`.github/workflows/release.yml`)

Triggered on tag push `v*.*.*` with per-tag concurrency (`release-${{ github.ref_name }}`, `cancel-in-progress: false`):

1. **`validate-tag`**:
   - Checks out full history (`fetch-depth: 0`), verifies `GITHUB_SHA` is an ancestor of `origin/main`.
   - Enforces strict SemVer without leading zeros (`verify-release-version.mjs`) and runs `npm run build`, `npm run lint:codebase`, and `test-release-guards.mjs`.
2. **`test-matrix`, `differential`, `real-runtime`**:
   - Runs all CI verification gates including Racket `8.10-bc` differential conformance and 4-platform `real-runtime` checks.
3. **`package-and-verify`**:
   - Builds once and packages `mdl-language-<ver>.vsix` and the three standalone `.tgz` packages.
   - Smoke-tests all three npm tarballs, verifies package content allowlists, and verifies VSIX execution + Restricted Mode on both VS Code `1.90.2` and `1.96.4` under `xvfb-run -a`.
   - Generates `dist/PROVENANCE.json` (with per-artifact SHA-256 digests and `sources.lock.json`) and `dist/SHA256SUMS`, verifies `sha256sum -c SHA256SUMS`, and uploads artifacts with `retention-days: 30`.
4. **`publish-release`**:
   - Downloads the exact verified artifacts, re-verifies `sha256sum -c SHA256SUMS` and tag immutability (`TAG_SHA == PROVENANCE.commit`), creates a draft GitHub Release, cleans up the draft via `trap` if post-checks fail, and publishes the release.

   - If a release is already published, verifies the SHA-256 digest of each existing expected asset and uploads only missing assets to an editable release. Conflicting assets and drafts require inspection.

## Recovery Procedures

- **Published release missing assets**: Reruns use the workflow from the original tag. If that workflow predates asset recovery, recover the verified artifacts from the original run, check `SHA256SUMS` and confirm the tag points to the commit in `PROVENANCE.json`, then attach the missing assets without overwriting existing files.
- **Existing draft or failed release**: If `publish-release` fails before cleanup or a stale draft exists for `vX.Y.Z`, inspect and delete the draft release (`gh release delete vX.Y.Z --yes`) before re-running the workflow.
- **Bad tag before publication**: Delete the remote tag (`git push --delete origin vX.Y.Z`) and local tag (`git tag -d vX.Y.Z`), fix on `main` via PR, and re-tag only after `main` CI is green.
- **Do not overwrite published releases**: Never force-move an already published release tag; increment the patch version instead.
