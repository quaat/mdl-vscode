# M6B Evidence Report — Native MDL Source-Level Debugger (`0.7.0`)

## Summary
- **Status**: `PASS` (local unit, real-runtime DAP, VS Code Electron integration, Restricted Mode, release/provenance guards, and packaged `0.7.0` VSIX smoke tests all passed; PRs open and unmerged).
- **Upstream Runtime PR (`quaat/mdl-racket`)**: https://github.com/quaat/mdl-racket/pull/240 (`feat/m6b-debugger` @ `c2cb6a3f809f4f1943296a57d1146373420c1214`, base `feat/m6a-listener` `9f97803`).
- **Extension Branch (`quaat/mdl-vscode`)**: `m6b-native-debugger` — PR https://github.com/quaat/mdl-vscode/pull/7.

## Verification Commands and Results

| Check | Command | Result |
| --- | --- | --- |
| Upstream M6B debug tests | `cd /home/thomas/project/quaat/mdl-racket/.cache/m6b-worktree && TMPDIR=/tmp raco test tests/debug_source_test.rkt tests/debug_protocol_test.rkt` | `PASS` (5 tests passed) |
| Upstream full Racket suite | `PLTCOLLECTS=/home/thomas/project/quaat/mdl-racket/.cache/m6b-worktree: TMPDIR=/tmp make -C /home/thomas/project/quaat/mdl-racket/.cache/m6b-worktree test-racket` | `PASS` (5793 tests passed) |
| Build & Security/Type Lint | `npm run build && npm run lint:codebase` | `PASS` (`v0.7.0`, 10 packages typechecked, zero forbidden APIs or raw `any`) |
| Strict Workspace & Grammar Tests | `MDL_CI_STRICT=1 MDL_RACKET_DIR=/home/thomas/project/quaat/mdl-racket/.cache/m6b-worktree npm test` | `PASS` (all workspaces including 3/3 `@mdl-tools/debug-adapter` real-runtime DAP tests, 108/108 corpus grammar checks) |
| Release & Provenance Guards | `node scripts/test-release-guards.mjs && node scripts/test-publish-release.mjs && node scripts/test-provenance.mjs` | `PASS` |
| VS Code Integration + Restricted Mode | `MDL_RACKET_DIR=/home/thomas/project/quaat/mdl-racket/.cache/m6b-worktree MDL_REQUIRE_DEBUGGER=1 npm run test:integration` | `PASS` (10/10 Electron integration tests + `[restricted-mode] PASS`) |
| VSIX Packaging (`0.7.0`) | `npm run package` | `PASS` (`dist/mdl-language-0.7.0.vsix`, 14 files, 416.06 KB) |
| Packaged VSIX Smoke Test | `MDL_REQUIRE_RACKET=1 MDL_RACKET_DIR=/home/thomas/project/quaat/mdl-racket/.cache/m6b-worktree node scripts/smoke-vsix.mjs` | `PASS` (`quaat.mdl-language@0.7.0` runtime + Restricted Mode verified on VS Code 1.90.2) |

## Independent Review
- See [REVIEW.md](REVIEW.md) for all 9 findings (2 HIGH, 2 MEDIUM, 5 LOW/INFO) from subagent `a25e995c` and their verified fixes.

## Supported & Unsupported Scope
- **Supported**: `#lang mdl` and `fload-loader` debugging via DAP (`type: "mdl"`), line breakpoints (with relocation and pending `FLOAD` resolution), `continue`/`next`/`stepIn`/`stepOut`/`pause`/`terminate`, stack trace with source attribution (`original`/`macro`/`dynamic`), side-effect-free bounded `Locals`/`Globals`/`OBLISTs` inspection, Workspace Trust (`Restricted Mode`) refusal, user-scoped runtime executable isolation, and saved-source checks.
- **Unsupported**: Conditional breakpoints, expression evaluation in watch/hover (`supportsEvaluateForHovers: false`), `setVariable`, and remote/network debug transports.
