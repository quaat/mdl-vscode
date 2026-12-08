# M6B Independent Review Dispositions

Independent read-only review performed by subagent `a25e995c` across:
- `quaat/mdl-racket` (`feat/m6a-listener..feat/m6b-debugger`, initially `7cf4a18`, updated to `c2cb6a3`)
- `quaat/mdl-vscode` (`m6a-interactive-listener..m6b-native-debugger`)

## Findings and Dispositions

| ID | Severity | Repo | Finding | Disposition |
| --- | --- | --- | --- | --- |
| M6B-REV-01 | HIGH | `mdl-racket` | `safe-format-value` and `debug-variables` called `mdl-list->list` / `mdl-type-name`, crashing on cyclic/improper `mpair` lists or host Racket values. | **FIXED** (`c2cb6a3` in `mdl/debug.rkt`): added `safe-mpair-items` (cycle-safe, improper-tail-safe, bounded) and `safe-type-name` + `with-handlers` around `form-elements`. |
| M6B-REV-02 | HIGH | `mdl-vscode` | `resolveDebugConfigurationWithSubstitutedVariables` wrapped `assertTrustedLocalExecution` in `try/catch` without checking its `boolean` return value. | **FIXED** (`packages/vscode-mdl/src/runtime/debug.ts`): explicitly checks `if (!assertTrustedLocalExecution(...)) return undefined;`. |
| M6B-REV-03 | MEDIUM | `mdl-racket` | `mdl-debug-terminate-signal` raised inside `trigger-stop!` during `exn:fail?` stop escaped sibling `with-handlers`. | **FIXED** (`c2cb6a3` in `mdl/debug.rkt`): wrapped `exn:fail?` inside an outer `with-handlers ([mdl-debug-terminate-signal? ...])`. |
| M6B-REV-04 | MEDIUM | `mdl-vscode` | `MdlDebugClient.doStart` leaked spawned `racket` process and left `startPromise` rejected if `initialize` timed out; `sendRpcWithTimeout` left timed-out `id` in `this.pending`. | **FIXED** (`packages/mdl-runtime/src/debugProtocol.ts`): `doStart` calls `await this.forceKill()` and resets `startPromise = undefined` on error; `sendRpcWithTimeout` deletes `id` from `this.pending` on timeout. |
| M6B-REV-05 | LOW | `mdl-racket` | `debug-variables` materializes full `VECTOR`/`UVECTOR` arrays before pagination slicing. | **ACCEPTED / BOUNDED**: `debug-variables` `list` case is now bounded at 10,000 items via `safe-mpair-items`; array slicing optimization deferred. |
| M6B-REV-06 | LOW | `mdl-racket` | `safe-format-value` checks `string?` instead of `mdl-string?` (MDL `STRING` formats as `#<STRING>`). | **DEFERRED**: documented; `STRING` values still safely inspect without side effects. |
| M6B-REV-07 | LOW | `mdl-racket` | `mdl/loader.rkt` invokes `current-mdl-load-observer` per top-level form, re-emitting `breakpoint` events. | **ACCEPTED**: `debug-on-file-loaded!` is idempotent; no correctness impact. |
| M6B-REV-08 | INFO | `mdl-racket` | Overhead when `current-mdl-debug-hook` is `#f`. | **VERIFIED**: `compiler.rkt` emits zero instrumentation when `current-mdl-compile-debug?` is `#f`; `mdl-debug-step!` / `mdl-with-debug-frame` short-circuit immediately. |
| M6B-REV-09 | LOW | `mdl-vscode` | Dirty non-entry MDL files were not checked before debug launch. | **FIXED** (`packages/vscode-mdl/src/runtime/debug.ts`): checks all dirty `file:` MDL documents via `ensureSavedIfDirty`. |

## Second Review Round (PR #7 Remediation)

Independent remediation review against PR #7 head `3810cee` and `quaat/mdl-racket` PR #240 (`c2cb6a3`):

| ID | Category | Finding | Disposition |
| --- | --- | --- | --- |
| 1.1 | CI / Packaging | `verify-package-contents.mjs` and `smoke-vsix.mjs` rejected `extension/dist/debugAdapter.js`; `unit.test.ts` omitted `debugAdapter.js` scan; release guards lacked missing-`debugAdapter.js` test. | **FIXED** (`0af4a53`). |
| 1.2 | CI / Coverage | No hosted `real-debugger` job with `MDL_REQUIRE_DEBUGGER=1`; `suite.test.ts` used bare `return`; `packaged-vsix-runner.ts` and `verify-examples.mjs` did not exercise the debugger; `ci.yml` lacked top-level `permissions: contents: read`. | **FIXED** (`b9e5f34`, `4bcd7ee`). |
| 1.3 | Test Stability | `suite.test.ts` armed uncleaned 15s timers inside 20s timeout and left sessions active on failure; `dap.test.ts` used 20s timeout against 15s start timeout. | **FIXED** (`b9e5f34`). |
| D1 | Trust Boundary | `entryFile` in `dap.ts` could override validated `program`; `debug.ts` spread `...config`. | **FIXED** (`7bba676`): adapter reads `program` only; `debug.ts` builds explicit allowlist object. |
| D2 | Launch Validation | `debug.ts` skipped canonical root, directory, and `readFirstLineWithinRoot` checks; `Uri.file(...)` check was vacuous. | **FIXED** (`7bba676`): validates non-local URI schemes, canonical `rootDir`, `validateExecutionDirectory`, and `readFirstLineWithinRoot`. |
| D3 | Config Hygiene | `debug.ts` fell back to `process.env.MDL_RACKET_DIR`. | **FIXED** (`7bba676`): removed fallback; `readUserScopedRuntimeConfig()` only. |
| D4 | Adapter Launch | `DebugAdapterExecutable` relied on inherited `ELECTRON_RUN_AS_NODE`. | **FIXED** (`7bba676`): passes `{ env: { ELECTRON_RUN_AS_NODE: "1" } }`. |
| D5 | Protocol Robustness | Malformed runtime frames/entries could throw in `dap.ts` or crash listener dispatch. | **FIXED** (`88db65d`): added runtime validators in `debugProtocol.ts`, dropped malformed items with stderr output, isolated `emitEvent` listeners. |
| D6 | Framing / Chunking | Outbound DAP messages used 1 MiB `MAX_REQUEST_BYTES` and unchunked output; `sendMessage` threw on encode error. | **FIXED** (`88db65d`): 32K-char surrogate-safe output chunking in `dap.ts`, `MAX_FRAME_BYTES` in `cli.ts`, error-reporting `sendMessage`. |
| D7 | Negotiation | `debugProtocol.ts` only rejected `debugSupported === false`. | **FIXED** (`88db65d`): requires `debugSupported === true`, `debugProtocolVersions` containing `1.0`, and matching `protocolVersion`. |
| D8 | Timeouts / Queue | `sendRpc` had no timeout; `cli.ts` queued `disconnect`/`terminate`/`pause` behind hung requests without `.catch`. | **FIXED** (`88db65d`): added `rpcTimeoutMs` (30s default), immediate dispatch for `disconnect`/`terminate`/`pause`, and `.catch` on queue. |
| D9 | Process Cleanup | `forceKill` signaled only direct child; `cli.ts` lacked signal/error handlers; 2s terminate timeout raced upstream 2s wait; spawn error waited 3s. | **FIXED** (`88db65d`): `killProcessTree`, 4s terminate timeout + 500ms exit grace, `onError` sets `exited = true`, `cli.ts` signal/error handlers. |
| D10 | Diagnostics | Missing `mdl/debug-protocol` surfaced raw Racket trace; `probeRuntime` did not expose `debugSupported`. | **FIXED** (`88db65d`): actionable `INCOMPATIBLE_RUNTIME` message; `debugSupported` exposed in `probeRuntime` and `mdl.checkRuntime`. |
| D11 | DAP Lifecycle | `initialized` emitted in `initialize` before `launch`. | **FIXED** (`97b7acd`): emitted after `client.launch()` succeeds, before `launch` response. |
| D12 | Variables Paging | Variables silently cut at 100; `Globals` unsorted. | **FIXED** (`97b7acd`): pages up to 1000, sorts named scopes, appends `"N more not shown"` marker when capped. |
| D13 | Exit Events | `exited` could be emitted twice. | **FIXED** (`97b7acd`): tracked with `exitedEmitted` flag. |
| D14 | Breakpoints | `setBreakpoints` could misalign array or forward empty `source.path`. | **FIXED** (`97b7acd`): rejects missing `source.path`; builds response by index. |
| D15 | Symlink Paths | Upstream `normalize-path` returned canonical paths differing from symlinked client paths (reproduced against `c2cb6a3`). | **FIXED** (`97b7acd`): maintains `canonicalToClientPath` map and translates outbound `source.path`. |
| D16 | "All" Limits | DAP `levels: 0` / `count: 0` returned 0 items. | **FIXED** (`97b7acd`): mapped `0` / absent to `MAX_STACK_FRAMES` (200) / `MAX_VARIABLES_CAP` (1000). |
| M1 | `#lang mdl` Detector | Three separate regex detectors; `dap.ts` read whole file unbounded. | **FIXED** (`7bba676`): exported `isLangMdlFirstLine` and `detectExecutionModeFromFirstLine` from `@mdl-tools/runtime`; bounded 4 KiB read in `dap.ts`. |
| M2 | Program Input | `inputResponse` was dead code; stdin unsupported in debugger. | **FIXED**: removed dead `inputResponse` method (`88db65d`) and documented unsupported stdin in `ADR-0025`, `docs/DEBUGGING-MDL.md`, `docs/DEBUGGER-PROTOCOL.md`, and `README.md`. |
| M3 | ADR Alignment | `ADR-0023` listed `source`/`--stdio`; `ADR-0024` overstated cleanup; `DEBUGGER-PROTOCOL.md` listed unused `args`. | **FIXED**: aligned `ADR-0023`, `ADR-0024`, and `DEBUGGER-PROTOCOL.md` with implementation. |
| M4 | Evidence & Docs | `REPORT.md`, `STATUS.md`, `README.md` lacked G01–G27 table, hosted URLs, and honest `NOT RUN` / open PR state. | **FIXED**: rewritten with hosted CI run URLs and exact gate dispositions. |
| M5 | Adapter Packaging | `CHANGELOG.md` implied standalone `mdl-debug-adapter` CLI release. | **FIXED**: clarified `0.7.0` ships the debug adapter only inside the VSIX. |
| M6 | Activation Events | `onDebugInitialConfigurations` activated on any language's debug config creation. | **FIXED**: removed `onDebugInitialConfigurations` from `packages/vscode-mdl/package.json`. |
| M7 | Small Cleanups | Dirty save prompt wording/scope; `smoke-vsix.mjs` shelling out to `python3`; `"Listener frame"` strings in `protocol.ts`. | **FIXED**: `"Save and Debug"` scoped to `rootDir` (`7bba676`), neutral `"Protocol frame"` strings (`88db65d`), `listZipEntries` import in `smoke-vsix.mjs`. |
