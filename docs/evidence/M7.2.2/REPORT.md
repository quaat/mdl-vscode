# M7.2.2 Cross-Repository Production Hardening — Evidence Report

- **Target Milestone:** M7.2.2 (Pre-M7.3 Production Hardening)
- **Date:** 2026-12-10
- **mdl-vscode base `main`:** `dd75a82453df3d724ca15335bd4509a3db3b3f5c` (merged `PR #11`)
- **mdl-vscode hardening branch:** `feat/m7.2.2-prod-hardening`
- **Historical reader-oracle pin (`sources.lock.json`):** `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` (preserved unchanged)
- **Native-testing runtime pin (`runtime-compatibility.json`):** `af4f7fa42d43afe49d9c67361f420e6c21519c67` (`quaat/mdl-racket#245` merged)
- **Upstream Workstream C + G PR (`quaat/mdl-racket#246`):** `74359b143dca2d44639788ee93a3184613e18f0a`

## Summary of Workstreams

1. **Consolidated Merges (`H01`, `H02`):** Merged `quaat/mdl-racket#245` (`#120` pre-allocation guard -> `af4f7fa`), `quaat/mdl-racket#244` (`TECHNICAL-DEBT.md` -> `c58943d`), and `quaat/mdl-vscode#11` (`dd75a82`), advancing `runtime-compatibility.json` `testing` pin to `af4f7fa`.
2. **Workstream A — Release Transaction Safety:** Replaced direct release creation/publish shell sequences with an explicit 8-state machine (`scripts/lib/publish-release.mjs` & `scripts/publish-release.mjs`), paginated draft lookup fallback, `PATCH /releases/{id}` publishing, pre/post-publish tag SHA verification, `releaseId`-scoped draft cleanup, and 15 regression scenarios (`scripts/test-publish-release.mjs`).
3. **Workstream B — 9-Artifact Distribution:** Added `mdl-tools-repl-<ver>.tgz` (`packages/mdl-repl`, bundling internal `@mdl-tools/*` packages cleanly) and `mdl-emacs-<ver>.tar.gz` (`scripts/package-emacs.mjs`, `scripts/smoke-emacs-pkg.mjs`), single source-of-truth `scripts/lib/release-manifest.mjs`, strict provenance & package verification (`verify-package-contents.mjs`, `generate-provenance.mjs`), and updated `docs/INSTALL.md` / `docs/RELEASE.md`.
4. **Workstream C — Upstream Resource Guards (`quaat/mdl-racket#246`):** Added `check-allocation-limit` parameter guards to `current-mdl-max-allocation-elements` and `current-mdl-max-string-length`, expanded `tests/allocation_guard_test.rkt`, and documented all allocation paths and non-sandbox limits in `docs/RESOURCE-SAFETY.md`.
5. **Workstream D — Runtime/CLI Bounds & Timeouts:** Eliminated `O(N * output)` legacy JSON amplification (`MAX_LEGACY_CHILD_OUTPUT_BYTES = 4096`, omitting redundant passing multi-child stdout/stderr), added `--suite-timeout` (`suiteTimeoutMs` / `suiteDeadlineMs`), bounded `formatJsonReport` to `16 MiB` with two-stage compaction, halted legacy suites after `abortedByInfrastructure`, and validated `220`-case stress JUnit XML with Python `xml.etree.ElementTree`.
6. **Workstream E — Cross-Platform Qualification:** Documented Linux (Racket 8.10 BC, 8.14 CS; Node 20/22) and Windows (Racket 8.14 CS; Node 22) coverage, and explicitly recorded macOS as **`UNVERIFIED`** (`macos-15` runner provisioning failure) across `README.md`, `docs/STATUS.md`, `packages/vscode-mdl/CHANGELOG.md`, and `mdl-racket` `TD-09`.
7. **Workstream F — M7.3 Plan:** Authored [M7.3 Test Explorer Plan](../../plans/M7.3-TEST-EXPLORER-PLAN.md) covering all 13 `@mdl-tools/runtime` API sufficiency criteria, thin UI adapter design, trust separation, non-goals, and acceptance matrix.
8. **Workstream G — Technical-Debt Reconciliation:** Reconciled `mdl-racket/docs/TECHNICAL-DEBT.md` linking `docs/RESOURCE-SAFETY.md`, adding `TD-09` (`macOS UNVERIFIED`), updating `#214` `A6`/`A7` status, and keeping `#177` and M4 baselines intact.

## Failing-Before / Passing-After Evidence

- **Legacy O(N × output) amplification (`testService.ts`):** Before Workstream D, 200 passing child outcomes in one legacy file with 50 KiB stdout serialized to `> 10 MiB`; after bounding passing multi-child outcomes and capping per-child output to `4096` B, `suite.outcomes.length === 200` serialized in `< 100 KiB` (`testServiceHardening.test.ts` Workstream D).
- **Pre-allocation parameter guard (`mdl/runtime/core.rkt`):** Before Workstream C, `(current-mdl-max-allocation-elements 1.5)` or `+nan.0` / `-1` bypassed validation; after adding `check-allocation-limit`, invalid values fail immediately with a contract error (`tests/allocation_guard_test.rkt`, 638 tests passed with `logical_gc_test.rkt`).
- **Draft release lookup (`publish-release.mjs`):** Before fix (`M722-REV-01`), `GET /releases/tags/{tag}` 404s on GitHub drafts; after adding paginated `/releases` fallback + `releaseId` `PATCH` + missing-assets fail-closed guard, scenario 15 in `scripts/test-publish-release.mjs` verifies fail-closed cleanup (`15/15` scenarios pass).
