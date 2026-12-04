# M5 Independent Adversarial Review Record

- **Reviewers**:
  - OpenAI Codex CLI (`codex exec --sandbox read-only`, `gpt-6.2-sol`)
  - Independent Read-Only Review Subagent (`M5 Independent Adversarial Reviewer`)
- **Reviewed Baseline**: `2a61b74` (diff `1ce8fef..2a61b74`)
- **Final Code-Bearing Commit**: `59655ab`

## Findings & Dispositions

### High (Codex CLI: 0 Critical, 3 High)
1. **High #1 — Automatic workspace task on folder open (`MdlTaskProvider.resolveTask`)**:
   - *Fix (`59655ab`)*: `packages/vscode-mdl/src/runtimeController.ts` now refuses tasks with `runOptions.runOn === "folderOpen"`, scopes resolution to `task.scope`, verifies canonical `fs.realpathSync` containment, and verifies `#lang mdl` header when `mode === "lang-mdl"`.
2. **High #2 — Unresolved relative executable / Windows CWD binary lookup (`discovery.ts`, `runner.ts`)**:
   - *Fix (`59655ab`)*: Added `resolveTrustedExecutable()` requiring absolute paths when `/` or `\` is present and resolving bare command names strictly against absolute `PATH` entries (never CWD). Required `mdlRacketPath` to be absolute. Windows `taskkill.exe` uses `${SystemRoot}\System32\taskkill.exe` with `5000ms` timeout.
3. **High #3 — Environment variable injection (`PLTCONFIGDIR`, `PATH`/`PATHEXT`, `=`, NUL bytes)**:
   - *Fix (`59655ab`)*: Expanded both `FORBIDDEN_PROJECT_ENV_KEYS` (`projectConfig.ts`) and `FORBIDDEN_ENV_KEYS` (`runner.ts`) to block `PATH`, `PATHEXT`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `LD_AUDIT`, `DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`, `DYLD_FRAMEWORK_PATH`, `PLTCOLLECTS`, `PLTADDONDIR`, `PLTUSERHOME`, `PLTCONFIGDIR`, `PLTCOMPILEDROOTS`, `PLT_EXTENSION_LIB_PATHS`, `PLTPLANETDIR`, `RACKET_EXE`. Rejected empty/=`/`\0` keys and `\0` in `args`/`env`, and deduplicated case-insensitively on Windows. Regression tests added in `workspace.test.ts` and `runtime.test.ts`.

### Medium (Codex CLI & Subagent)
1. **Symlink escapes & unbounded `fs.readFileSync` in `runtimeController.ts`**: Added `resolveContainedPath()` (`fs.realpathSync` containment), `readFirstLineBounded()` (`fstatSync().isFile()` + 4 KiB cap), `64 KiB` bounded `readProjectExecutionConfig`, and `{ flag: "wx" }` + symlink checks in `mdl.createProject`.
2. **`fload-loader` structured diagnostics lost on `status: "FAIL"`**: Updated `FLOAD_LOADER_DRIVER` (`runner.ts`) to emit `__MDL_DIAG__` JSON from `res.failure` before `(exit 1)`, and fixed `diagnosticBaseDir` in `runtimeController.ts` to use `workingDirectory` in `fload-loader` mode. Verified with a real `mdl-racket` regression test in `runtime.test.ts`.
3. **Process lifecycle, timer leaks & stdin `EPIPE`**: Guarded `terminate()` with `terminating` in `runner.ts`, attached `child.stdin.on("error", () => {})`, removed `setInterval` in `runInTerminal` (added `try/catch` around `runner.start` and clean `pty.close()` settlement), capped `lineBuf` at `16 KiB`, and gated terminal streaming on `maxOutputBytes`.
4. **Test Runner cancellation, exclusions & stale diagnostics**: Wired `token.onCancellationRequested` via `onSession`, respected `request.exclude`, clamped `testTimeoutMs` to `[1000, 600000]`, cleared/published `runtimeDiagnostics` with monotonic `runGeneration`, capped `discoverTestsStatic` at `500` items, and cleaned up `testController.items` on `onDidCloseTextDocument`.

### Low & Tooling
- Updated `scripts/lint-codebase.mjs` to forbid static packages from importing `@mdl-tools/runtime` and forbid non-method `exec`/`execSync` in `mdl-runtime`.
- Added `timeoutMs: 30_000` and honest `mdl_websrv` reporting in `scripts/verify-examples.mjs`.
- Updated `docs/SECURITY.md` to reflect `untrustedWorkspaces: "limited"`.

### Residual Limitations Noted Honestly
- Workspace Trust is an authorization boundary, not an OS process sandbox.
- Node.js lacks `openat`/`O_DIRECTORY`, so atomic directory-fd-anchored traversal is not available at the OS handle level.
- Remote extension hosts and Windows UNC shares are outside the local-only `file:` scheme check if configured with a remote `file:` path.
- Named-test runs (`TestController`) execute the containing test file rather than filtering individual cases inside Racket.
