# M7.2.3 — Final Production Hardening and Contract Closure Report

- **Date:** 2026-12-10
- **Downstream PR:** [`quaat/mdl-vscode#13`](https://github.com/quaat/mdl-vscode/pull/13) (`feat/m7.2.2-prod-hardening` based on `main` @ `dd75a82`)
- **Upstream PR:** `quaat/mdl-racket#246` (`feat/m7.2.2-resource-safety` @ `74359b143dca2d44639788ee93a3184613e18f0a`, base `c58943d`)
- **Pinned `sources.lock.json` reader-oracle:** `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` (preserved unchanged)
- **Pinned `runtime-compatibility.json` roles:** `listener` `84eb824`, `debugger` `450f2ab`, `testing` `af4f7fa42d43afe49d9c67361f420e6c21519c67` (`quaat/mdl-racket#246` merged-baseline pin update pending maintainer merge authorization)

---

## Finding Resolutions (`F-17`–`F-22`)

| ID | Summary | Verification |
|---|---|---|
| `F-17`, `F-18` | Extracted `scripts/lib/gh-release-deps.mjs` with injectable `execFileSync`; changed draft publish flag from `-f draft=false` to `-F draft=false`; established draft ownership strictly from `createDraftRelease` response (`id`, `draft === true`, `tag_name`); performed upload/verify/publish/cleanup by confirmed release ID; rejected duplicate/unexpected/mismatched assets; revalidated identity and tag SHA during recovery and post-publish; cleaned up mid-upload failures without touching published/external/unknown releases. | `node scripts/test-publish-release.mjs` (`20/20` PASS) + `node scripts/test-release-guards.mjs` + `node scripts/test-provenance.mjs` |
| `F-19` | Introduced `createMonotonicDeadline` (`performance.now()`) shared across `probeRuntime`, `listProjectTests`, `discoverNativeTestsRuntime`, `executeNativeTestPlan`, and legacy `runProjectTests`; classified `PROBE_TIMEOUT` and discovery timeouts as `"timeout"`; clamped `initTimeoutMs`/`testTimeoutMs`/`overallTimeoutMs` to remaining budget while keeping `cleanupTimeoutMs` independent; documented synchronous admission limits in [docs/TESTING-CLI.md](../../TESTING-CLI.md). | `testServiceHardening.test.ts` `M7.2.3 F-19/F-20` + `test:real-testing` (`12/12` PASS) |
| `F-20` | Enforced aggregate suite output retention (`DEFAULT_MAX_SUITE_OUTPUT_BYTES = 4 MiB`, hard cap `8 MiB`) during collection via `enforceAggregateOutcomeOutput` across native and legacy runs, distinguishing empty (`!outputTruncated && !outputOmitted`), truncated (`outputTruncated: true`), and omitted (`outputOmitted: true`). | `testServiceHardening.test.ts` `M7.2.3 F-19/F-20` |
| `F-21` | Guaranteed `16 MiB` (`MAX_SERIALIZED_REPORT_BYTES`) JSON ceiling in `formatJsonReportSafe`, `formatJsonReport` (`ReportSizeLimitError`), and `--list --reporter json` (`formatBoundedListJson`) across all outcome, diagnostic, `completeness`, and `inventory` fields; emits machine-readable `REPORT_SIZE_LIMIT_EXCEEDED` and exits `3` on overflow. | `cli.test.ts` `M7.2.3 F-21` + `verify-junit-consumer.mjs` (`4` suites, `236` cases PASS) |
| `F-22` | Independent review of `mdl-racket#246` (`74359b1`) confirmed BC/CS allocation guards (`check-allocation-limit`, `mdl-check-pre-allocation!`), historical error precedence, initializer non-execution, and `DIVERT-AGC`/`BLOAT` accounting; `quaat/mdl-racket#246` is `10/10` green and merge-ready. Downstream `runtime-compatibility.json` update to the merge commit remains explicitly **pending** maintainer merge of `#246`. | `raco test allocation_guard_test.rkt logical_gc_test.rkt` (`638/638` PASS) + `test:real-runtime` (`26/26`), `test:compat-smoke` (`1/1`), `mdl-test` (`8/8`) vs `74359b1` |

---

## Remaining Limitations & Technical Debt

- **macOS (`UNVERIFIED`):** `macos-15` hosted runners remain disabled due to provisioning failures (`mdl-racket` `TD-09`); macOS runtime, CLI, and VS Code integration remain explicitly `UNVERIFIED`.
- **Upstream `mdl-racket#246` merge pending:** Downstream suites are qualified against `mdl-racket#246` PR head `74359b1`; post-merge `runtime-compatibility.json` pin advancement and re-run wait on maintainer authorization to merge `#246`.
- **Single-user local trust boundary:** Workspace Trust authorizes execution (`0` evaluation in static paths or Restricted Mode), not OS-level sandboxing; cumulative allocation bounds across loops remain tracked under `mdl-racket#120` / `docs/RESOURCE-SAFETY.md`.
