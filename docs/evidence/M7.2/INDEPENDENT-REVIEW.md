# M7.2 Independent Adversarial Review (`feat/m7.2-native-testing-cli`)

## Review Metadata

- **Reviewer**: `M7.2 Independent Reviewer` (read-only `research` subagent)
- **Scope**: `packages/mdl-runtime/src/nativeTesting.ts`, `types.ts`, `discovery.ts`, `testing.ts`, `index.ts`; `packages/mdl-workspace/src/projectConfig.ts`; `packages/vscode-mdl/schemas/mdl.project.schema.json`; `packages/mdl-test/src/cli.ts`, `reporters.ts`, `package.json`, `build.mjs`; `scripts/smoke-test-pkg.mjs`; `.github/workflows/ci.yml`; `runtime-compatibility.json`; `AGENTS.md`; `packages/mdl-runtime/test/nativeTesting.test.ts`; `packages/mdl-test/test/cli.test.ts`

## Findings & Dispositions

| ID | Severity | Location | Summary | Disposition |
| --- | --- | --- | --- | --- |
| F1 | High | `packages/mdl-test/src/cli.ts:354` | `computeExitCode` omitted `s.cancelled > 0` check | **Fixed & Verified**: added `\|\| s.cancelled > 0` and regression test |
| F2 | Medium | `packages/mdl-runtime/src/nativeTesting.ts:1068-1085` | `buildNativeTestPlan` fabricated directory `entryFile` when `discoveries.length === 0` and `--name` passed | **Fixed & Verified**: added `missing: true` plan item + `maxItems` bound, emits `missing` without spawning Racket |
| F3 | Medium | `packages/mdl-runtime/src/nativeTesting.ts:1038` | Intra-file `disc.duplicateNames` silently dropped | **Fixed & Verified**: propagated `disc.duplicateNames` into `plan.duplicateIdentities` and emitted `discovery-failure` |
| F4 | Medium | `packages/mdl-runtime/src/nativeTesting.ts:794,808` | Multi-line `Content-Length` regex & late aggregate budget check | **Fixed & Verified**: anchored single-header regex and checked `aggregateProtocolBytes + totalFrameLen` before body wait |
| F5 | Medium | `packages/mdl-runtime/src/nativeTesting.ts:852` | Spawn `onError` waited 5s `cleanupTimeoutMs` in `terminateTree` | **Fixed & Verified**: set `exited = true` in `handle.onError` |
| F6 | Low | `packages/mdl-test/src/cli.ts` | `--list --output` lacked `mkdirSync` and exit-3 `try/catch` | **Fixed & Verified**: shared `writeReportOutput` helper |
| F7 | Low | `packages/mdl-test/src/cli.ts:272` | `resolveContainedFile` accepted directories inside workspace | **Fixed & Verified**: added `fs.statSync(realTarget).isFile()` check |
| F8 | Low | `packages/mdl-runtime/src/nativeTesting.ts:848` | `stderr` decoded without `StringDecoder` | **Fixed & Verified**: switched to `StringDecoder("utf8")` with `end()` flush |
| F9 | Low | `packages/mdl-test/src/cli.ts:623,633` | Legacy mode omitted `session.endStdin()` and `readFileSync` guard | **Fixed & Verified**: added `session.endStdin()` and `try/catch` |
| F10 | Low | `packages/mdl-runtime/src/nativeTesting.ts:1204` | Upfront check omitted `testProtocolVersions` check | **Fixed & Verified**: checked `testProtocolVersions.includes("1.0")` in `executeNativeTestPlan` and `cli.ts` |

## Section 21 Criteria (Post-Remediation)

All 10 criteria (Historical semantic preservation, Protocol bounds, Safe value rendering & truncation, False-pass prevention, Test identity & selection, Timeout & cancellation races, Process cleanup, CLI reporting, Runtime compatibility, Workspace & executable trust boundaries) are **PASS** with zero unresolved Critical or High findings.
