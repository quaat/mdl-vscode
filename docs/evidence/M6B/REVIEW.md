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
