# M5 Independent Adversarial Review Record

- **Reviewers**:
  - OpenAI Codex CLI (`codex exec --sandbox read-only`)
  - Independent Read-Only Review Subagent (`M5 Independent Adversarial Reviewer`)
- **Hardening Review Baseline (`b1bf97a`, `1ce8fef..b1bf97a`)**: **0 Critical, 1 High, 8 Medium, 1 Low**

## Findings & Dispositions (Hardening Pass)

### High
1. **High #1 — Unshared test discovery budgets across roots (`packages/vscode-mdl/src/runtime/testing.ts`)**:
   - *Fix*: `discoverProjectTests()` now tracks shared `remainingFiles` (`MAX_DISCOVERED_TEST_FILES = 200`) and `remainingBytes` (`MAX_TOTAL_TEST_BYTES = 10 MiB`) budgets across all workspace folders, and `collectWorkspaceTestFiles` stops early at `remainingFiles` and `HARD_MAX_DIR_ENTRIES`.

### Medium
2. **`readFirstLineWithinRoot` raw `fs.openSync` fallback (`packages/vscode-mdl/src/runtime/config.ts`)**:
   - *Fix*: Added `readBoundedFilePrefixWithinRoot` in `packages/mdl-workspace/src/fsPolicy.ts` using `checkPathWithinRoot`, `O_NOFOLLOW | O_NONBLOCK`, `fstatSync().isFile()`, bounded chunked reading, incomplete trailing UTF-8 trimming, and post-read canonical path verification; removed raw `fs.openSync` from `config.ts`.
3. **Process-tree termination & `mdl.stopExecution` reporting (`packages/mdl-runtime/src/runner.ts`, `packages/vscode-mdl/src/runtime/index.ts`)**:
   - *Fix*: Added non-zero `taskkill` fallback (`process.kill(pid, signal)`), retained POSIX `forceKillTimer` (unref'd) in `finish()` if `process.kill(-pid, 0)` reports live group members after leader exit, and updated `mdl.stopExecution` to verify `runner.getActiveSessionIds().length === 0` after `disposeAll` instead of unconditionally reporting "Stopped".
4. **Windows `.cmd`/`.bat` resolution with `shell: false` (`packages/mdl-runtime/src/runner.ts`)**:
   - *Fix*: Restricted `win32` direct-launch (`shell: false`) extensions in `isExecutableFile` and `resolveTrustedExecutable` to `[".exe", ".com"]`, normalized resolved paths via `fs.realpathSync.native`, and added Windows `.cmd` rejection + case-normalized assertions in `runtime.test.ts`.
5. **Cross-chunk multibyte UTF-8 truncation (`packages/mdl-runtime/src/runner.ts`)**:
   - *Fix*: Replaced raw `Buffer` chunk concatenation with `StringDecoder("utf8")` + `sliceUtf8Safe` byte-bounded `appendStreamChunk` so a multibyte UTF-8 character split across two pipe chunks at `maxOutputBytes` never leaves orphaned leading bytes (`U+FFFD`). Added real subprocess regression test #12 in `subprocess.test.ts`.
6. **Synchronous `runMdlTests` launch errors in `runTestProfile` (`packages/vscode-mdl/src/runtime/testing.ts`)**:
   - *Fix*: Wrapped `await runMdlTests(...)` in `try/catch` so synchronous launch failures mark started `target` and child items as `errored` cleanly and continue remaining files.
7. **Duplicate test markers masking failures (`packages/mdl-runtime/src/testing.ts`)**:
   - *Fix*: Updated `aggregateTestSuite()` to collapse duplicate test names into a single `failed` `TestCaseResult` (`"Duplicate test marker reported."`), preventing `.find()` from surfacing an earlier `PASS`. Added regression assertion in `runtime.test.ts`.
8. **Example & real-runtime VS Code/VSIX test coverage (`scripts/verify-examples.mjs`, `suite.test.ts`, `packaged-vsix-runner.ts`)**:
   - *Fix*: `verify-examples.mjs` now passes `discoveredNames`, asserts `suite.status === "passed"`, and verifies a failing test fixture (`suite.status === "failed"`). `suite.test.ts` and `packaged-vsix-runner.ts` now also exercise `mdl.runProject` with real `mdl-racket`.
9. **Restricted Mode return-value assertions (`packages/vscode-mdl/test/integration/restricted.test.ts`)**:
   - *Fix*: Added `assert.strictEqual(..., undefined)` assertions for `mdl.checkRuntime`, `mdl.runCurrentFile`, and `mdl.runProject` in Restricted Mode.

### Low
10. **In-flight document edits vs. stale runtime diagnostics (`packages/vscode-mdl/src/runtime/diagnostics.ts`)**:
    - *Fix*: `RuntimeDiagnosticManager` now tracks `lastEditAtGen` in `clearUri()` and skips publishing diagnostics for any URI edited at or after the run's generation.

## Residual Limitations Noted Honestly
- Workspace Trust is an authorization boundary, not an OS process sandbox.
- Node.js lacks `openat`/`O_DIRECTORY`, so atomic directory-fd-anchored traversal is not available at the OS handle level.
- Remote extension hosts and Windows UNC shares mapped to `file:` URIs are outside local-only physical filesystem guarantees.
- Named-test runs (`TestController`) execute the containing test file rather than filtering individual cases inside Racket.
- A successful run that discovers and reports zero tests yields `no-tests` (never `passed`).

## §7 Final Acceptance Review (`feec8bc`)

- **Codex CLI Blocker**: `codex exec --sandbox read-only` failed with `401 Unauthorized` ("Failed to refresh token: Your access token could not be refreshed") / rate limit.
- **Alternative Independent Reviewer**: Read-only `research` subagent (`M5 Release Readiness Reviewer`) reviewing `15ea620..feec8bc` across all 7 §7 areas (**0 Critical, 0 High, 1 Medium, 3 Low**).
- **Medium #1 Disposition**: Duplicate static `<DEFTEST>` names colliding on `TestItem.id` in `packages/vscode-mdl/src/runtime/testing.ts` (`reconcileTestItem`) were disambiguated with `#line:col` so `discoveredNames` preserves duplicates and `aggregateTestSuite` rejects them cleanly.
- **Low (Non-Blocking)**: (1) POSIX `killProcessTree` `ESRCH` guard on `-pid`, (2) conservative double-counting of open overlays in the 200-file/10 MiB budget, (3) dedicated unit tests for `MAX_PROBE_OUTPUT_BYTES` and `generate-provenance.mjs` (`generate-provenance.mjs` is exercised in packaging & CI `package-and-verify`).
