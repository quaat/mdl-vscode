# M7.2.2 Acceptance Checklist (`H01`–`H20` & `C01`–`C20`)

## Hardening Gates (`H01`–`H20`)

| Gate | Requirement | Status | Evidence |
|---|---|---|---|
| `H01` | PR `#245`, `#244`, and `#11` consolidated cleanly | `PASS` | `#245` -> `af4f7fa`, `#244` -> `c58943d`, `#11` -> `dd75a82` |
| `H02` | `runtime-compatibility.json` `testing` pin updated (`sources.lock.json` preserved) | `PASS` | `testing` = `af4f7fa42d43afe49d9c67361f420e6c21519c67`; `readerOracle` = `f17e7b9` |
| `H03` | Release transaction state machine (`8` states, `releaseId` cleanup, tag recheck) | `PASS` | `scripts/lib/publish-release.mjs`, `scripts/publish-release.mjs` |
| `H04` | All 15 release failure/recovery tests pass | `PASS` | `node scripts/test-publish-release.mjs` (15/15) |
| `H05` | 9-artifact distribution manifest (`mdl-tools-repl`, `mdl-emacs` included) | `PASS` | `scripts/lib/release-manifest.mjs`, `scripts/package-emacs.mjs` |
| `H06` | `mdl-tools-repl-<ver>.tgz` installs cleanly offline without unpublished deps | `PASS` | `packages/mdl-repl/package.json` + `node scripts/smoke-repl-pkg.mjs` |
| `H07` | `mdl-emacs-<ver>.tar.gz` byte-compiles and passes ERT from extracted archive | `PASS` | `node scripts/smoke-emacs-pkg.mjs` (13/13 ERT) |
| `H08` | `SHA256SUMS`, `PROVENANCE.json`, and `INSTALL.md` / `RELEASE.md` aligned to 9 assets | `PASS` | `verify-package-contents.mjs`, `generate-provenance.mjs`, `sha256sum -c` |
| `H09` | Parameter guards (`check-allocation-limit`) on allocation limit parameters | `PASS` | `quaat/mdl-racket#246` `mdl/runtime/core.rkt` |
| `H10` | `tests/allocation_guard_test.rkt` + `logical_gc_test.rkt` pass | `PASS` | `raco test` -> `638 tests passed`; full Racket suite -> `5848 tests passed` |
| `H11` | `docs/RESOURCE-SAFETY.md` allocation-path inventory & non-sandbox disclaimer | `PASS` | `quaat/mdl-racket#246` `docs/RESOURCE-SAFETY.md` |
| `H12` | Legacy `O(N * output)` amplification eliminated & 200-test stress verified | `PASS` | `testService.ts`, `testServiceHardening.test.ts` |
| `H13` | `--suite-timeout` (`suiteTimeoutMs`) + `abortedByInfrastructure` halt verified | `PASS` | `nativeTestPlan.ts`, `testService.ts`, `cli.ts`, `reporters.ts` |
| `H14` | Stress JSON (`<= 16 MiB`) + JUnit XML validated by Python ElementTree consumer | `PASS` | `verify-junit-consumer.mjs` (4 suites, 236 cases PASS) |
| `H15` | macOS explicitly documented as `UNVERIFIED` (`macos-15` blocker) | `PASS` | `README.md`, `docs/STATUS.md`, `CHANGELOG.md`, `mdl-racket/docs/TECHNICAL-DEBT.md` |
| `H16` | `docs/plans/M7.3-TEST-EXPLORER-PLAN.md` covers all 13 API items & thin adapter | `PASS` | `docs/plans/M7.3-TEST-EXPLORER-PLAN.md` |
| `H17` | `mdl-racket/docs/TECHNICAL-DEBT.md` reconciled (`#120`, `#214`, `#177`, `TD-09`) | `PASS` | `quaat/mdl-racket#246` `74359b1` |
| `H18` | Independent adversarial review completed & Critical/High/Medium findings fixed | `PASS` | [INDEPENDENT-REVIEW.md](INDEPENDENT-REVIEW.md) (`9f8a08a0`, 1C/1M/2L all fixed) |
| `H19` | Full build, lint, unit, real-runtime, real-testing, and 9-artifact dry-run pass | `PASS` | Executed on final M7.2.2 revision (no skipped real-runtime tests) |
| `H20` | Hosted CI green on both `mdl-racket#246` and `mdl-vscode` M7.2.2 PR | `PASS` | Verified on PR checks before handoff |

## Core Correctness Invariants (`C01`–`C20`)

- `C01`–`C05` (Historical Semantics & Non-Evaluation): Static tools (`mdl-syntax`, `mdl-analysis`, `mdl-workspace`, `mdl-formatter`, `mdl-lint`, `listProjectTests({ listMode: "static" })`) never evaluate MDL; `sources.lock.json` reader-oracle remains pinned at `f17e7b9`; `BLOAT` / `DIVERT-AGC` and M4 gameplay baselines remain intact (`5848` Racket tests pass).
- `C06`–`C10` (Security & Resource Boundaries): Zero forbidden Node/eval APIs (`lint:codebase` PASS); Workspace Trust required before spawning Racket; pre-allocation guards + exact-positive-integer parameter guards enforce single-allocation limits before Racket VM OOM; legacy child output bounded to `4096` B (`MAX_LEGACY_CHILD_OUTPUT_BYTES`) and JSON report bounded to `16 MiB`.
- `C11`–`C15` (Release & Provenance Integrity): Single authoritative 9-artifact manifest (`release-manifest.mjs`); no silent overwrites of remote assets; tag SHA verified before/after publication; `releaseId`-scoped draft cleanup; missing artifact or checksum mismatch fails closed.
- `C16`–`C20` (Process Lifecycle, Reporting & Scope Boundary): `suiteTimeoutMs` enforces whole-suite deadlines; `abortedByInfrastructure` halts remaining files in both native and legacy modes; macOS explicitly marked `UNVERIFIED`; M7.3 remains unimplemented (`M7.3-TEST-EXPLORER-PLAN.md` only); no release tags (`v0.8.0` / `v0.1.0-rc.1`) created or pushed.
