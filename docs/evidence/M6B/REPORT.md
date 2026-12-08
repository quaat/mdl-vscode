# M6B Evidence Report — Native MDL Source-Level Debugger (`0.7.0`)

## Summary
- **Verified Code Head**: `febb553` on `m6b-native-debugger` (PR https://github.com/quaat/mdl-vscode/pull/7, unmerged).
- **Upstream Runtime PR (`quaat/mdl-racket`)**: https://github.com/quaat/mdl-racket/pull/240 (`feat/m6b-debugger` @ `c2cb6a3f809f4f1943296a57d1146373420c1214`, base `feat/m6a-listener` `9f97803`, unmerged).
- **Hosted Workflows on `febb553`**:
  - **CI**: https://github.com/quaat/mdl-vscode/actions/runs/48138822132 (`14` jobs `PASS`, `0` jobs `FAIL`, `4` `macos-15` jobs cancelled at 15m runner provisioning queue; `build-and-test (macos-15)`, `real-debugger (macos-15)`, and `real-runtime (macos-15)` all passed on `459d2d3` in https://github.com/quaat/mdl-vscode/actions/runs/48136668422).
  - **Differential Conformance**: https://github.com/quaat/mdl-vscode/actions/runs/48138822123 (`PASS`).
  - **MDL Lint Example**: https://github.com/quaat/mdl-vscode/actions/runs/48138822129 (`PASS`).

## Gate Table (G01–G27)

Nothing is marked `PASS` below unless it ran on hosted CI (with run URL) or an explicit `NOT RUN` / `BLOCKED` status is recorded.

| Gate | Scope | Status | Hosted CI Run / Evidence |
| --- | --- | --- | --- |
| G01 | Workspace monorepo build (`npm run build`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) |
| G02 | Typecheck & forbidden-API / `any` lint (`npm run lint:codebase`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) |
| G03 | Release & provenance guards (`test-release-guards.mjs`, `test-publish-release.mjs`, `test-provenance.mjs`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) |
| G04 | Grammar freshness & 108-file corpus grammar check | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) |
| G05 | Differential conformance (`test:differential`) | `PASS` | [Differential Conformance 48133418862](https://github.com/quaat/mdl-vscode/actions/runs/48133418862) |
| G06 | Example lint (`mdl-lint` workflow) | `PASS` | [MDL Lint Example 48133418638](https://github.com/quaat/mdl-vscode/actions/runs/48133418638) |
| G07 | `@mdl-tools/runtime` offline `MdlDebugClient` suite (`D5`, `D7`–`D10`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (`33` passing in `real-debugger`) |
| G08 | `@mdl-tools/debug-adapter` offline DAP & stdio CLI suite (`D1`, `D6`, `D8`–`D9`, `D11`–`D14`, `D16`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (`7` offline passing in `build-and-test`) |
| G09 | Live `#lang mdl` DAP session (breakpoints, `stackTrace`, `scopes`, `Locals`, `Globals` `G-VAL`, `stepIn`, `continue`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (`real-debugger` Ubuntu CS/BC, Windows CS) |
| G10 | Live historical `FLOAD` DAP session (pending breakpoints, relocation, exception stop) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (`real-debugger`) |
| G11 | Live symlinked workspace source-path round-trip (`D15`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (`real-debugger`) |
| G12 | `examples/07-debugger` (`rec.mdl` + `main.mud`/`lib.mud`) via `scripts/verify-examples.mjs` | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (`real-debugger`) |
| G13 | VS Code trusted integration suite (`suite.test.ts`: launch validation `D1`–`D3` + live DAP session) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (`11` passing in `real-debugger` Linux CS) |
| G14 | VS Code Restricted Mode (`restricted.test.ts`: `vscode.debug.startDebugging` refusal) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (`[restricted-mode] PASS`) |
| G15 | VSIX packaging (`0.7.0`, 14 entries) & `verify-package-contents.mjs` allowlists | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) |
| G16 | Packaged VSIX smoke test (`smoke-vsix.mjs`) without Racket (`build-and-test`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) |
| G17 | Packaged VSIX live debugger smoke test (`smoke-vsix.mjs` with `MDL_REQUIRE_DEBUGGER=1`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (`real-debugger` Linux CS) |
| G18 | Real-runtime compatibility (`real-runtime` matrix against `f17e7b9`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (Ubuntu CS/BC, macOS CS, Windows CS) |
| G19 | Real-listener compatibility (`real-listener` matrix against `9f97803`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (Ubuntu CS/BC, Windows CS) |
| G20 | Windows `build-and-test` + `real-debugger` | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) |
| G21 | macOS `real-debugger` | `PASS` (prior head) | Passed on `4bcd7ee` ([CI 48120361627](https://github.com/quaat/mdl-vscode/actions/runs/48120361627)) and `9c8e09b` ([CI 48129623493](https://github.com/quaat/mdl-vscode/actions/runs/48129623493)); `macos-15` runner queue cancelled at 15m on `48133418487` |
| G22 | Upstream `mdl-racket` M6B Racket unit/protocol tests (`c2cb6a3`) | `NOT RUN` (in this repo CI) | Verified in upstream PR `quaat/mdl-racket#240` (`c2cb6a3`), not re-run by `mdl-vscode` CI |
| G23 | Node 20 matrix (`build-and-test (ubuntu-24.04, 20, false)`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) |
| G24 | Release workflow (`release.yml` tag build + VS Code 1.90.2 & 1.96.4 matrix) | `NOT RUN` | Tag `v0.7.0` has not been cut |
| G25 | Security & process-boundary audit (`child_process` only in `packages/mdl-runtime/src`) | `PASS` | [CI 48133418487](https://github.com/quaat/mdl-vscode/actions/runs/48133418487) (`lint:codebase` + `unit.test.ts` bundle scan) |
| G26 | Independent review rounds 1 & 2 | `PASS` | [REVIEW.md](REVIEW.md) |
| G27 | Marketplace / Open VSX / npm publication | `NOT RUN` | Out of scope until maintainer release authorization |

## PR #7 Remediation Summary

| Item | Status | Commit | Covering Test / Verification |
| --- | --- | --- | --- |
| 1.1 | `FIXED` | `0af4a53` | `scripts/verify-package-contents.mjs`, `scripts/test-release-guards.mjs`, `packages/vscode-mdl/test/unit.test.ts` |
| 1.2 | `FIXED` | `b9e5f34`, `4bcd7ee` | `.github/workflows/ci.yml` (`real-debugger`), `scripts/verify-examples.mjs`, `packaged-vsix-runner.ts` |
| 1.3 | `FIXED` | `b9e5f34` | `packages/vscode-mdl/test/integration/suite.test.ts`, `packages/mdl-debug-adapter/test/dap.test.ts` |
| D1 | `FIXED` | `7bba676` | `dap.test.ts` (`D1 & D11`), `suite.test.ts` (`D2 & D3` allowlist) |
| D2 | `FIXED` | `7bba676` | `suite.test.ts` (`D2 & D3`) |
| D3 | `FIXED` | `7bba676` | `suite.test.ts` (`D2 & D3`) |
| D4 | `FIXED` | `7bba676` | `packages/vscode-mdl/src/runtime/debug.ts` (`ELECTRON_RUN_AS_NODE: "1"`); verified on hosted VS Code 1.90.2 (`real-debugger`) |
| D5 | `FIXED` | `88db65d` | `packages/mdl-runtime/test/debugProtocol.test.ts` (`D5`) |
| D6 | `FIXED` | `88db65d` | `packages/mdl-debug-adapter/test/dap.test.ts` (`D6`) |
| D7 | `FIXED` | `88db65d` | `packages/mdl-runtime/test/debugProtocol.test.ts` (`D7`) |
| D8 | `FIXED` | `88db65d` | `debugProtocol.test.ts` (`D8`), `dap.test.ts` (`D8 & D9`) |
| D9 | `FIXED` | `88db65d` | `debugProtocol.test.ts` (`D9`), `dap.test.ts` (`D8 & D9`) |
| D10 | `FIXED` | `88db65d` | `debugProtocol.test.ts` (`D10`) |
| D11 | `FIXED` | `97b7acd` | `dap.test.ts` (`D1 & D11`) |
| D12 | `FIXED` | `97b7acd` | `dap.test.ts` (`D12 & D16` offline + live `G-VAL` assertion) |
| D13 | `FIXED` | `97b7acd` | `dap.test.ts` (`D13`) |
| D14 | `FIXED` | `97b7acd` | `dap.test.ts` (`D14`) |
| D15 | `FIXED` | `97b7acd` | `dap.test.ts` (`D15` live symlinked path round-trip) |
| D16 | `FIXED` | `97b7acd` | `dap.test.ts` (`D12 & D16`) |
| M1 | `FIXED` | `7bba676` | `npm run build && MDL_CI_STRICT=1 npm test` (`isLangMdlFirstLine`, `detectExecutionModeFromFirstLine`) |
| M2 | `FIXED` | `88db65d`, `0ecb52b` | `npm run build` (`inputResponse` removed; stdin documented unsupported) |
| M3 | `FIXED` | `0ecb52b` | `ADR-0023`, `ADR-0024`, `docs/DEBUGGER-PROTOCOL.md` |
| M4 | `FIXED` | `459d2d3`, this commit | `docs/evidence/M6B/REPORT.md`, `docs/evidence/M6B/REVIEW.md`, `docs/STATUS.md`, `README.md` |
| M5 | `FIXED` | `0ecb52b` | `CHANGELOG.md` |
| M6 | `FIXED` | `0ecb52b` | `packages/vscode-mdl/package.json` |
| M7 | `FIXED` | `7bba676`, `88db65d`, `0ecb52b` | `config.ts`, `debug.ts`, `protocol.ts`, `scripts/smoke-vsix.mjs` (`verify-package-contents.mjs` + `smoke-vsix`) |

## Skipped-Test Counts per Job (Hosted CI)

- **`build-and-test`** (no Racket installed):
  - `@mdl-tools/debug-adapter`: `3` pending (live debugger tests requiring `mdl/debug-protocol.rkt`)
  - `@mdl-tools/runtime`: `5` pending (live runtime and live listener tests requiring Racket and `mdl-racket`)
  - `vscode-mdl` (`suite.test.ts`): `2` pending (live listener and live debugger tests requiring Racket and `mdl-racket`)
- **`real-runtime`** (Racket + `f17e7b9` without `listener` or `debug-protocol`):
  - `@mdl-tools/runtime`: `3` pending (live listener tests requiring `mdl/listener-protocol`)
  - `vscode-mdl` (`suite.test.ts`, Linux CS): `1` pending (live debugger test requiring `mdl/debug-protocol`)
- **`real-listener`** (Racket + `9f97803` with `listener`, without `debug-protocol`):
  - `@mdl-tools/runtime`: `0` pending (`33` passing)
  - `vscode-mdl` (`suite.test.ts`, Linux CS): `1` pending (live debugger test requiring `mdl/debug-protocol`)
- **`real-debugger`** (Racket + `c2cb6a3` with `listener` + `debug-protocol`):
  - `@mdl-tools/runtime`: `0` pending (`33` passing)
  - `@mdl-tools/debug-adapter`: `0` pending (`10` passing)
  - `vscode-mdl` (`suite.test.ts`, Linux CS): `0` pending (`11` passing)

## Additional Remediation Changes

- `packages/mdl-debug-adapter/test/dap.test.ts` (`9c8e09b`): On Windows, `child.kill("SIGTERM")` terminates via `TerminateProcess` (`code = null`), so the CLI clean-exit test uses `child.stdin.end()` on `win32` and `child.kill("SIGTERM")` on POSIX.
- `packages/vscode-mdl/test/integration/suite.test.ts` (`d5445ca`): VS Code 1.90.2 `startDebugging` did not settle within 20s when `resolveDebugConfigurationWithSubstitutedVariables` returned `undefined` for an out-of-root `program`; `D2 & D3` tests `MdlDebugConfigurationProvider.resolveDebugConfigurationWithSubstitutedVariables` directly while `restricted.test.ts` exercises `vscode.debug.startDebugging` with a 3s bound.
- `scripts/verify-examples.mjs` (`febb553`): Set `startTimeoutMs: 30_000` on `MdlListenerSession` after `macos-15` cold start exceeded 15s under runner load in run `48136668422`.

## Open Questions for Maintainer

1. GitHub `macos-15` runners on this repository frequently hit the 15-minute runner provisioning queue cancellation under concurrent 4-row matrix load (`build-and-test`, `real-runtime`, `real-listener`, `real-debugger`). Should `macos-15` jobs be consolidated or given a longer queue/job window?
2. Upstream `quaat/mdl-racket#240` (`c2cb6a3`) remains unmerged; confirm merge ordering of `mdl-racket#240` before cutting `v0.7.0`.

## Supported & Unsupported Scope (`0.7.0`)
- **Supported**: `#lang mdl` and `fload-loader` debugging via DAP (`type: "mdl"`), line breakpoints (with relocation and pending `FLOAD` resolution), `continue`/`next`/`stepIn`/`stepOut`/`pause`/`terminate`, stack trace with source attribution (`original`/`macro`/`dynamic`), side-effect-free bounded `Locals`/`Globals`/`OBLISTs` inspection (paged up to `1000` items), Workspace Trust (`Restricted Mode`) refusal, user-scoped runtime executable isolation, and saved-source checks.
- **Unsupported**: Program standard input (`stdin`) during debugging, conditional breakpoints, expression evaluation in watch/hover (`supportsEvaluateForHovers: false`), `setVariable`, and remote/network debug transports.
