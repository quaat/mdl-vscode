# Release Process & Recovery Guide

## Pre-Release Verification

1. Verify `package.json`, all `packages/*/package.json`, and `package-lock.json` share the exact target SemVer (`X.Y.Z`, no leading zeros) and zero unpinned `^`/`~`/`*` dependencies:
   ```bash
   node scripts/verify-release-version.mjs --check-sync
   node scripts/test-release-guards.mjs
   node scripts/test-publish-release.mjs
   node scripts/test-provenance.mjs
   ```
2. Verify all PRs are merged into `main` in dependency order and hosted CI on `main` is green.
3. Obtain explicit maintainer authorization before pushing a production tag (`vX.Y.Z`) or publishing to npm / VS Code Marketplace / Open VSX.

## Automated Release Workflow (`.github/workflows/release.yml`)

Triggered on tag push `v*.*.*` with per-tag concurrency (`release-${{ github.ref_name }}`, `cancel-in-progress: false`):

1. **`validate-tag`**:
   - Checks out full history (`fetch-depth: 0`), verifies `GITHUB_SHA` is an ancestor of `origin/main`.
   - Enforces strict SemVer without leading zeros (`verify-release-version.mjs`) and runs `npm run build`, `npm run lint:codebase`, and `test-release-guards.mjs`.
2. **`test-matrix`, `differential`, `real-runtime`, `real-listener`, `real-debugger`, `real-testing`, `combined-latest-runtime`**:
   - Runs all CI verification gates including Racket `8.10-bc` differential conformance, legacy `real-runtime` compatibility (`sources.lock.json` `mdl_racket`), mandatory `real-listener` (`MDL_REQUIRE_LISTENER=1`, including `mdl-repl` and Linux Emacs ERT tests), `real-debugger` (`MDL_REQUIRE_DEBUGGER=1`), `real-testing` (`MDL_REQUIRE_TESTING=1`), and `combined-latest-runtime` pinned via `runtime-compatibility.json`.
3. **`package-and-verify`**:
   - Builds once and packages all 7 package artifacts (`mdl-language-<ver>.vsix`, `mdl-tools-lint-<ver>.tgz`, `mdl-tools-language-server-<ver>.tgz`, `mdl-tools-formatter-<ver>.tgz`, `mdl-tools-test-<ver>.tgz`, `mdl-tools-repl-<ver>.tgz`, `mdl-emacs-<ver>.tar.gz`).
   - Smoke-tests all 5 npm tarballs + the standalone Emacs archive in clean isolated environments, verifies package content allowlists, and verifies VSIX execution, persistent listener, native debugger, and Restricted Mode on both VS Code `1.90.2` and `1.96.4` under `xvfb-run -a` with `MDL_REQUIRE_LISTENER=1`, `MDL_REQUIRE_DEBUGGER=1`, and `MDL_REQUIRE_TESTING=1`.
   - Generates `dist/PROVENANCE.json` (`schemaVersion: 1` build metadata including `sourcesLock` and `runtimeCompatibility` — not a cryptographic attestation) and `dist/SHA256SUMS` (9-artifact release inventory), rejects any missing expected artifact, verifies `sha256sum -c SHA256SUMS`, and uploads artifacts with `retention-days: 30`.
4. **`publish-release` (`scripts/publish-release.mjs`)**:
   - Downloads the exact verified artifacts, re-verifies `sha256sum -c SHA256SUMS` (rejecting duplicate or unexpected entries), `PROVENANCE.json` consistency, and tag immutability (`TAG_SHA == PROVENANCE.commit`).
   - Uses an explicit 8-state publication lifecycle (`absent -> owned-draft -> verified-draft -> publish-attempted -> published -> verified-published`, or `unknown`): verifies draft inventory before publishing, rechecks tag SHA immediately before and after publication, binds pre-publish draft cleanup strictly to the invocation-owned `releaseId`, and **never** automatically deletes a published release, externally created draft, or unknown-state release. Non-404 GitHub API errors are never treated as release absence.

## Recovery Procedures

- **Published release missing assets**: Reruns use the workflow from the original tag. If that workflow predates asset recovery, recover the verified artifacts from the original run, check `SHA256SUMS` and confirm the tag points to the commit in `PROVENANCE.json`, then attach the missing assets without overwriting existing files.
- **Existing draft or failed release**: If `publish-release` fails before cleanup or a stale draft exists for `vX.Y.Z`, inspect and delete the draft release (`gh release delete vX.Y.Z --yes`) before re-running the workflow.
- **Bad tag before publication**: Delete the remote tag (`git push --delete origin vX.Y.Z`) and local tag (`git tag -d vX.Y.Z`), fix on `main` via PR, and re-tag only after `main` CI is green.
- **Do not overwrite published releases**: Never force-move an already published release tag; increment the patch version instead.
