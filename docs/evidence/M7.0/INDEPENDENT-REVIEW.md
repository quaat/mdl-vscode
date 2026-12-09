# M7.0 Independent Review Report

- **Date**: 2026-12-09
- **Codex Availability**: Attempted `codex exec --sandbox read-only` — blocked by authentication error:
  `ERROR codex_login::auth::manager: Failed to refresh token: Your access token could not be refreshed. Please log out and sign in again.`
- **Fallback**: Executed two separate, fresh read-only `research` subagent reviews per `AGENTS.md`:
  1. **Production Stabilization Review (Workstreams A–C)**: `M7.0 Stabilization Reviewer` (`251afa8b-4b59-43dc-a4d9-94430a0130ad`)
  2. **Feasibility Spike, ADRs & Governance Review (Workstreams D–E)**: `M7.0 Spike & ADR Reviewer` (`1c05dfcb-3d38-4f76-936a-8c4f548b2ec3`)

---

## 1. Production Stabilization Review Findings & Dispositions

Zero Critical or High findings.

| # | Severity | Finding | Disposition |
|---|---|---|---|
| **R1-1** | Medium | URI canonicalization mismatch in `testing.ts` between `openDocumentOverlays` (`doc.uri.toString()`) and `projectDiscoveredFiles` (`canonicalPath`) | **Fixed**: Added `canonicalUriString(filePath)` using `canonicalizeRootPath` across `refreshTestsForDocument`, `refreshSingleProjectFile`, `onDidSaveTextDocument`, `onDidCloseTextDocument`, and `onDidChangeTextDocument`. |
| **R1-2** | Medium | Structural security scanner (`ast-security-check.mjs`, a custom tokenizer and structural scanner rather than a complete TypeScript AST parser) missed bracket notation (`globalThis["eval"]`), `global` receiver, destructured `require("child_process")`, and string-aware template `${...}` brace counting | **Fixed**: Added `"global"`, bracket notation checks, `require("child_process")` destructured/namespace tracking, string/comment-aware template scanning, and 4 new negative tests in `test-ast-security.mjs`. |
| **R1-3** | Medium | Direct `${{ inputs.runtime-role }}` bash interpolation and `|| true` in `.github/actions/setup-mdl-runtime/action.yml` | **Fixed**: Passed `RUNTIME_ROLE` via `env:` and removed the `|| true` fallback branch. |
| **R1-4** | Medium | Partial test selection executes the whole legacy file and marks the parent file `TestItem` failed if an unselected sibling fails | **Accepted / Documented**: Legacy MDL files execute as whole processes (`mdl.testing` cannot isolate individual legacy tests); unselected child `TestItem`s are never marked, and the run output explicitly states whole-file execution. Native per-test execution is planned for `0.8.0` (M7.1–M7.3). |
| **R1-5** | Low | `decodeMdlStringLiteral` accepted trailing-escaped quote `"abc\"` | **Fixed**: Added odd-trailing-backslash check before unescaping. |
| **R1-6** | Low | `parseContentLength` overwrote duplicate `Content-Length` headers | **Fixed**: Reject duplicate `Content-Length` headers as `INVALID_FRAME`. |
| **R1-7** | Low | `probeRuntime` could mark `compatibilityStatus: "verified"` when `collection-file-path` probe failed | **Fixed**: Emit warning and keep `"partial"` when `mdlRacketPath` is configured and `resolvedCollectionDir` cannot be verified. |
| **R1-8** | Low | `refreshSingleProjectFile` did not log `detailed.truncated` | **Fixed**: Added truncation log line matching `refreshTestsForDocument`. |

---

## 2. Feasibility Spike & ADR Review Findings & Dispositions

No Critical findings. Four High and four Medium findings were identified against promoting the experimental `exp-test-spike.rkt` throwaway code to M7.1–M7.3 production:

| # | Severity | Finding | Disposition |
|---|---|---|---|
| **R2-1** | High | `exp-test-spike.rkt` did not catch `mdl-quit-signal?` or `load-spike-file!` errors, and `ERROR`/`ERRET` behavior needs explicit specification | **Captured in `M7.1-M7.3-native-testing-plan.md`**: M7.1 production `mdl/test.rkt` will wrap file loading and test invocation against `mdl-quit-signal?` and all load/reader/compiler errors. |
| **R2-2** | High | `exp-test-spike.rkt` checked Racket `string?` instead of `mdl-string?` (`mdl-string-view`) and `mdl-apply` instead of `mdl-apply-evaluated` for `mdl-function?` | **Captured in `M7.1-M7.3-native-testing-plan.md`**: M7.1 will use `mdl-string?`/`mdl-string-content` and `mdl-apply-evaluated`. |
| **R2-3** | High | `strip-lang-mdl-first-line` in spike stripped line 1's newline (shifting line numbers by `-1`) and defaulted `root-dir` to file directory | **Captured in `M7.1-M7.3-native-testing-plan.md`**: M7.1 will preserve line 1's newline (matching `mdl/debug.rkt`) and require explicit `--root`. |
| **R2-4** | High | `exp-test-spike.rkt` did not parameterize `(current-output-port)`/`(current-error-port)` or bound `capturedStdout` below `MAX_FRAME_BYTES` | **Captured in `M7.1-M7.3-native-testing-plan.md`**: M7.1 will parameterize both ports and stream/bound output events. |
| **R2-5** | Medium | Duplicate `TEST-REGISTER` silently overwrote in spike | **Captured in `M7.1-M7.3-native-testing-plan.md`**: M7.1 will reject duplicate registrations per ADR-0031. |
| **R2-6** | Medium | E6 debug fixture did not import `TEST-*` primitives | **Captured in `M7.1-M7.3-native-testing-plan.md`**: `0.8.1` (`M7.4`) `debug-run-file!` `mode: "test"` will install `mdl/test` primitives. |
| **R2-7** | Medium | `run_m70_spike.mjs` used `"exit"` vs `"close"` and single-PID `SIGKILL` | **Captured in `M7.1-M7.3-native-testing-plan.md`**: Production M7.2 orchestrator uses `MdlRuntimeRunner` (`killProcessTree` + `FrameParser` EOF check). |
| **R2-8** | Medium | ADR-0034 needed explicit exit code for `cancelled`/missing runtime and JUnit status mapping | **Fixed**: Updated `ADR-0034` with explicit exit code `3` for `cancelled`/incompatible runtime and concrete JUnit `<testcase>`/`<failure>`/`<error>`/`<skipped>` mapping. |
