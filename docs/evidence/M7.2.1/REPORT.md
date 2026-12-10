# M7.2.1 Consolidation & Production Hardening Report

**Branch:** `feat/m7.2-native-testing-cli` (PR [#11](https://github.com/quaat/mdl-vscode/pull/11))
**Merged `main` base:** `c94b3b0` (after PR [#12](https://github.com/quaat/mdl-vscode/pull/12) merge)
**Upstream MDL-Racket baseline:** `fc09b27af2dfaac32d8c8b946606bd7bbb96c0a8` (`runtime-compatibility.json` `testing` role)
**Upstream M7.2.1 PRs:**
- `quaat/mdl-racket#245` (`fix/issue-120-pre-alloc-guard` @ `ceb7114`): Issue #120 pre-allocation guard
- `quaat/mdl-racket#244` (`docs/m7.2.1-tech-debt-register` @ `7596629`): `docs/TECHNICAL-DEBT.md`

---

## 1. Finding Dispositions (`F-01`–`F-11`)

| Finding | Summary | Implementation |
| --- | --- | --- |
| `F-01` | Eliminate legacy testing false-pass paths | `packages/mdl-runtime/src/testService.ts` preserves authoritative file-level execution outcomes (`<file:rel>`) on non-zero exit, timeout, cancellation, malformed/duplicate markers, truncated output, or unselected sibling failures, and emits explicit `missing` outcomes for requested `--name` tests not reported. |
| `F-02` | Fail closed on incomplete discovery | `DiscoveryCompleteness` in `nativeTestPlan.ts` + `testService.ts` + `cli.ts` propagates `filesTruncated`, `dirTraversalTruncated`, `staticTruncated`, `planTruncated`, `unreadablePaths`, `encodingErrors`, `duplicateIdentities`, `runtimeDiscoveryFailures`, and `cancelled`. `--allow-empty` never overrides incomplete discovery. |
| `F-03`/`F-04` | End-to-end cancellation & bounded cleanup | `cli.ts` wires `SIGINT`/`SIGTERM` to `AbortController`; `probeRuntime()` accepts `AbortSignal`; `nativeTestProtocol.ts` validates timeout bounds (`1..3_600_000` ms), wraps `killProcessTree` + `waitExit` in `cleanupTimeoutMs`, prevents close-event races from dropping `cleanupError`, and halts further scheduling on `cleanupError`. |
| `F-05` | Strengthen identities & stale-plan handling | `nativeTestPlan.ts` supports workspace-qualified `exactIdentities`, `excludeIdentities`, overlapping selections, and verifies runtime `registrationIndex` against planned `registrationIndex` (`stale-plan` on mismatch). Consistency model & limitations documented in `docs/TESTING-CLI.md`. |
| `F-06` | Unify filesystem & discovery policy | `packages/mdl-runtime` depends on `@mdl-tools/workspace` and reuses `canonicalizeRootPath`, `checkPathWithinRoot`, `readBoundedRegularFile`, `HARD_MAX_CONFIG_BYTES`, `HARD_MAX_DIR_ENTRIES`, `HARD_MAX_TRAVERSAL_DEPTH`, `validateProjectConfig`, and `compileGlob`. |
| `F-07` | Strict native protocol validation | `nativeTestProtocol.ts` rejects missing/non-finite/negative `durationMs` and `initDurationMs`, invalid `registrationIndex`, malformed `source`, events after terminal frame, and contradictory exit code/signal; accepts `"cancelled"` terminal status. |
| `F-08` | Complete shared orchestration architecture | Extracted `nativeTestProtocol.ts`, `nativeTestPlan.ts`, and `testService.ts` (`loadTestProject`, `discoverProjectTestFiles`, `listProjectTests`, `runProjectTests`) in `@mdl-tools/runtime`; `mdl-test` CLI delegates to `testService.ts`. |
| `F-09` | Complete 7-artifact release preparation | Updated `.github/workflows/release.yml` (`real-testing`, `combined-latest-runtime`, `package-and-verify`), `generate-provenance.mjs`, `lib/publish-release.mjs`, `verify-package-contents.mjs`, and release guard/provenance/publish tests for all 7 artifacts including `mdl-tools-test-<ver>.tgz`. |
| `F-10` | Verify JUnit consumer compatibility | `reporters.ts` emits `<system-out>`/`<system-err>` on passing tests when non-empty; `scripts/verify-junit-consumer.mjs` validates 3 suites (16 scenarios) via Python `xml.etree.ElementTree`. |
| `F-11` | Synchronize documentation & acceptance records | Updated `README.md`, `CHANGELOG.md`, `docs/STATUS.md`, `docs/RUNTIME-COMPATIBILITY.md`, `docs/TESTING-CLI.md`, and created `docs/evidence/M7.2.1/REPORT.md` & `INDEPENDENT-REVIEW.md`. |

---

## 2. Gate Verification (`C01`–`C20`)

| Gate | Status | Evidence |
| --- | --- | --- |
| `C01` Legacy failures cannot pass | `PASS` | `testServiceHardening.test.ts` (`F-01`) + `cli.test.ts` spawned `dist/cli.js` (`exits 1 when legacy sibling fails`) |
| `C02` Missing selected tests not omitted | `PASS` | `testServiceHardening.test.ts` (`TEST-MISSING` emitted alongside passing `TEST-A`) + `nativeTesting.test.ts` |
| `C03` Incomplete discovery cannot pass | `PASS` | `testServiceHardening.test.ts` (`F-02`) + `cli.test.ts` (`computeExitCode` with `--allow-empty`) |
| `C04` Filesystem policy unified | `PASS` | `testService.ts` reuses `@mdl-tools/workspace` `fsPolicy.ts`; `testServiceHardening.test.ts` (`F-06`) |
| `C05` Cancellation reaches subprocesses | `PASS` | `testServiceHardening.test.ts` (scenarios 1–5, 10) + `cli.test.ts` spawned `dist/cli.js` `SIGINT` test (`pgrep` confirms no orphan) |
| `C06` Cleanup bounded & errors visible | `PASS` | `nativeTestProtocol.ts` (`terminateTree` + `cleanupPromise`); `testServiceHardening.test.ts` (scenarios 8–9) |
| `C07` Strict protocol validation | `PASS` | `nativeTestProtocol.ts`; `testServiceHardening.test.ts` (`F-07`) |
| `C08` Runtime identity matches plan | `PASS` | `nativeTestPlan.ts` (`registrationIndex` check); `testServiceHardening.test.ts` (`F-05`) |
| `C09` Consistency model accurate | `PASS` | Documented in `nativeTestPlan.ts` JSDoc & `docs/TESTING-CLI.md` §6 |
| `C10` Shared orchestration reusable | `PASS` | `testService.ts` tested directly in `testServiceHardening.test.ts` without CLI or VS Code |
| `C11` JUnit consumer verified | `PASS` | `scripts/verify-junit-consumer.mjs` (Python `xml.etree.ElementTree`, 3 suites / 16 scenarios) |
| `C12` Native testing mandatory in release | `PASS` | `.github/workflows/release.yml` (`real-testing` + `package-and-verify` `MDL_REQUIRE_TESTING=1`) |
| `C13` 7-artifact release dry-run | `PASS` | Local `package`, `smoke-*-pkg.mjs`, `verify-package-contents.mjs`, `generate-provenance.mjs`, `sha256sum -c SHA256SUMS`, `test-publish-release.mjs` |
| `C14` Combined latest-runtime gate | `PASS` | Added `combined-latest-runtime` job to `.github/workflows/ci.yml` and `.github/workflows/release.yml` (verified in hosted CI) |
| `C15` Existing regressions pass | `PASS` | `npm run build && npm run lint:codebase && npm test`, `test:real-testing`, `packages/mdl-test`, `mdl-racket` `test_racket.sh` (`5826` tests) |
| `C16` Status & acceptance docs synced | `PASS` | `README.md`, `CHANGELOG.md`, `docs/STATUS.md`, `docs/RUNTIME-COMPATIBILITY.md`, `docs/TESTING-CLI.md` |
| `C17` Upstream technical debt reconciled | `PASS` | `quaat/mdl-racket#244` (`docs/TECHNICAL-DEBT.md`) + `quaat/mdl-racket#245` (`#120`) |
| `C18` Independent review | `PASS` | `docs/evidence/M7.2.1/INDEPENDENT-REVIEW.md` |
| `C19` Hosted CI on final revisions | `PENDING` | Updated after push to PR #11 / PR #244 / PR #245 |
| `C20` M7.3 reusable API ready | `PASS` | `loadTestProject`, `discoverProjectTestFiles`, `listProjectTests`, `runProjectTests` exported from `@mdl-tools/runtime` |
