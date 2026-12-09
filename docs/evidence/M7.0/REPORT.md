# M7.0 Verification & Stabilization Report — Testing Stabilization and Native Testing Feasibility

- **Date**: 2026-12-09
- **MDL-VSCode Branch**: `m7.0-testing-stabilization` (based on `main` `3b52d9b47de3d743955a5ee41e2c1c09204d59a3`, `v0.7.1`)
- **MDL-Racket Baseline**: `450f2ab5e72d3489e0b27ecdb3cddc183b02a7ee`
- **Upstream Docs PR Branch**: `docs/m7.0-listener-debugger-docs`
- **Upstream Experimental Spike Branch**: `exp/m7.0-native-testing-spike` (unmerged)

## 1. Acceptance Gates

### Production Stabilization (`S01`–`S10`)

| Gate | Requirement | Status | Evidence |
|---|---|---|---|
| **S01** | All seven original findings have regression tests and dispositions | **PASS** | Findings A1–A5, B1–B3, C covered below and in `runtime.test.ts`, `testSelection.test.ts`, `debugProtocol.test.ts`, `dap.test.ts`, `test-ast-security.mjs` |
| **S02** | Legacy test selection reports exact selected-test inventory without misrepresenting execution isolation | **PASS** | `resolveSelectedTestPlan` (`testSelection.ts`), `testing.ts`, `testSelection.test.ts` (5 tests) |
| **S03** | Legacy marker ambiguity corrected or explicitly documented | **PASS** | `MDL-TEST-V2 <json>` added to `parseTestMarkers`; v1 colon limitation documented in `testing.ts` and `docs/RUNNING-MDL.md`; `runtime.test.ts` A3 test |
| **S04** | Failed tests do not unintentionally short-circuit independent example tests | **PASS** | `examples/05-test-suite/tests/math.test.mdl` and `scaffold.ts` use non-short-circuiting `<PROG ...>`; verified by real-runtime A4 test |
| **S05** | Test Explorer lifecycle and `mdl.project.json` updates pass regression tests | **PASS** | In-place `TestItem` reconciliation, debounced FS/doc watchers, `**/mdl.project.json` watcher, clean timer disposal in `testing.ts` |
| **S06** | Unrecoverable debugger framing errors invalidate affected sessions | **PASS** | Fail-closed `FrameParser` (`protocol.ts`), `MdlDebugClient.handleProtocolFailure` (`debugProtocol.ts`), `attachDapStdioTransport` (`transport.ts`), B1 tests |
| **S07** | Shared CI setup preserves existing mandatory gates | **PASS** | `.github/actions/setup-mdl-runtime/action.yml` used across `ci.yml` and `release.yml`; all `MDL_CI_STRICT=1` & `MDL_REQUIRE_*` gates preserved |
| **S08** | Runtime diagnostics identify actual collection resolution and missing capabilities | **PASS** | `discovery.ts` `collection-file-path` probe, `compatibilityStatus`, shadowing warnings, `mdl.checkRuntime` output, isolated Racket collection test |
| **S09** | All existing runtime, listener, debugger, static tooling and packaging regressions pass | **PASS** | Local `npm run build`, `lint:codebase`, `test-ast-security.mjs`, `test-release-guards.mjs`, `npm test`, and real-runtime/listener/debugger suites |
| **S10** | Governance and compatibility decisions documented | **PASS** | `docs/proposals/AGENTS-cross-repo-amendment.md`, `docs/COMPATIBILITY-MATRIX.md`, `docs/evidence/M6B/ACCEPTANCE-SUPPLEMENT-v0.7.1.md`, upstream docs PR |

### Experimental Feasibility (`P01`–`P08`)

See [FEASIBILITY-SPIKE.md](FEASIBILITY-SPIKE.md) for full details:

- **P01**: **PASS**
- **P02**: **PASS**
- **P03**: **PASS**
- **P04**: **PASS**
- **P05**: **PASS**
- **P06**: **PASS**
- **P07**: **PASS**
- **P08**: **PASS** (ADRs `0026`–`0034`)

## 2. Workstream Finding-by-Finding Disposition

| ID | Area | Disposition & Implementation |
|---|---|---|
| **A1** | Test selection | **Fixed**: `resolveSelectedTestPlan` computes exact selected file/child sets; unselected siblings are never marked; partial runs emit explicit whole-file notice |
| **A2** | Conservative static discovery | **Fixed**: `DEFINE TEST-*` validates zero-arg arglists (`()`, `"OPTIONAL"`, `"OPT"`, `"AUX"`, `"EXTRA"`, `"TUPLE"`, `"ARGS"`, `"CALL"`, `"NAME"`, `"ACT"`, `"BIND"`), skips positional-arg functions (`skippedNonZeroArg`), decodes `DEFTEST` strings with `decodeMdlStringLiteral` (`static-candidate`), flags duplicates |
| **A3** | Legacy marker handling | **Fixed + Documented**: `MDL-TEST-V2 <json>` supports colons/special characters unambiguously; v1 `MDL-TEST-FAIL <name>: <msg>` first-colon limitation documented |
| **A4** | Example & scaffold short-circuit | **Fixed**: Replaced `<AND <TEST-ADD> <TEST-MUL>>` with `<PROG ((R1 ...) (R2 ...)) ...>` in `examples/05-test-suite/tests/math.test.mdl` and `scaffold.ts` |
| **A5** | Test Explorer lifecycle | **Fixed**: In-place `TestItem` reconciliation preserves item identity & results; debounced FS (`150ms`) & doc (`200ms`) discovery; `**/mdl.project.json` watcher; clean timer disposal |
| **B1** | Protocol failures | **Fixed**: `FrameParser` fails closed without resync; `MdlDebugClient` invalidates session, rejects pending/future RPCs, emits `terminated`, and calls `forceKill()`; `attachDapStdioTransport` disposes `DapSession` and exits 1 |
| **B2** | Shared CI setup | **Fixed**: `.github/actions/setup-mdl-runtime/action.yml` consolidates Node, Racket, `npm ci`, corpora, runtime pin resolution, checkout, build, and capability check |
| **B3** | Static security checks | **Fixed**: `scripts/lib/ast-security-check.mjs` (a custom tokenizer and structural scanner — not a complete TypeScript AST parser — since `typescript@7.0.2` in this repo is native `tsgo` without `ts.createSourceFile`) wired into `lint-codebase.mjs` + `test-ast-security.mjs` |
| **C** | Installation diagnostics | **Fixed**: `probeRuntime()` queries `(collection-file-path ... "mdl")` without upstream changes, reports `resolvedCollectionDir`, `resolvedModules`, `compatibilityStatus`, and shadowing/missing-module warnings |
| **D1–D4** | Governance, docs, compatibility, v0.7.1 supplement | **Completed**: Proposed `AGENTS.md` amendment, upstream docs PR (`ff1320f`), `COMPATIBILITY-MATRIX.md` + informational 7.9 BC CI job, `ACCEPTANCE-SUPPLEMENT-v0.7.1.md` |
| **E1–E7** | Feasibility spike | **Completed**: Experimental spike on `exp/m7.0-native-testing-spike` (unmerged) verified all 7 scenarios and produced ADRs `0026`–`0034` & `M7.1-M7.3-native-testing-plan.md` |
