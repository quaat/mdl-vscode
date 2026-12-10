# M7.2.3 — Final Production Hardening and Contract Closure Report

- **Date:** 2026-12-10
- **Downstream PR:** [`quaat/mdl-vscode#13`](https://github.com/quaat/mdl-vscode/pull/13) (`feat/m7.2.2-prod-hardening` based on `main` @ `dd75a82`)
- **Upstream PR:** `quaat/mdl-racket#246` (`feat/m7.2.2-resource-safety` merged into `main` at `ec509b6a4f895f9eef99eaff1b7516c5a3c9bfe7`)
- **Pinned `sources.lock.json` reader-oracle:** `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` (preserved unchanged)
- **Pinned `runtime-compatibility.json` roles:** `listener` `84eb824`, `debugger` `450f2ab`, `testing` `ec509b6a4f895f9eef99eaff1b7516c5a3c9bfe7` (`pr: 246`)

---

## Finding Resolutions (`F-17`–`F-25`)

| ID | Summary | Verification |
|---|---|---|
| `F-17`, `F-18` | Extracted `scripts/lib/gh-release-deps.mjs` with injectable `execFileSync`; changed draft publish flag from `-f draft=false` to `-F draft=false`; established draft ownership strictly from `createDraftRelease` response (`id`, `draft === true`, `tag_name`); performed upload/verify/publish by confirmed release ID; rejected duplicate/unexpected/mismatched assets; revalidated identity and tag SHA during recovery and post-publish. | `node scripts/test-publish-release.mjs` (`20/20` PASS) + `node scripts/test-release-guards.mjs` + `node scripts/test-provenance.mjs` |
| `F-19` | Introduced `createMonotonicDeadline` (`performance.now()`) shared across `probeRuntime`, `listProjectTests`, `discoverNativeTestsRuntime`, `executeNativeTestPlan`, and legacy `runProjectTests`; classified `PROBE_TIMEOUT` and discovery timeouts as `"timeout"`; clamped `initTimeoutMs`/`testTimeoutMs`/`overallTimeoutMs` to remaining budget while keeping `cleanupTimeoutMs` independent; documented synchronous admission limits in [docs/TESTING-CLI.md](../../TESTING-CLI.md). | `testServiceHardening.test.ts` `M7.2.3 F-19/F-20` + `test:real-testing` (`12/12` PASS) |
| `F-20` | Enforced aggregate suite output retention (`DEFAULT_MAX_SUITE_OUTPUT_BYTES = 4 MiB`, hard cap `8 MiB`) during collection via `enforceAggregateOutcomeOutput` across native and legacy runs, distinguishing empty (`!outputTruncated && !outputOmitted`), truncated (`outputTruncated: true`), and omitted (`outputOmitted: true`). | `testServiceHardening.test.ts` `M7.2.3 F-19/F-20` |
| `F-21` | Guaranteed `16 MiB` (`MAX_SERIALIZED_REPORT_BYTES`) JSON ceiling in `formatJsonReportSafe`, `formatJsonReport` (`ReportSizeLimitError`), and `--list --reporter json` (`formatBoundedListJson`) across all outcome, diagnostic, `completeness`, and `inventory` fields; emits machine-readable `REPORT_SIZE_LIMIT_EXCEEDED` and exits `3` on overflow. | `cli.test.ts` `M7.2.3 F-21` + `verify-junit-consumer.mjs` (`4` suites, `236` cases PASS) |
| `F-22` | Reviewed, merged `mdl-racket#246` (`ec509b6`), and advanced `runtime-compatibility.json` `testing` pin to `ec509b6a4f895f9eef99eaff1b7516c5a3c9bfe7` while preserving `readerOracle`, `listener`, and `debugger`. | `raco test` (`638/638` PASS) + `test:real-runtime` (`26/26`), `test:compat-smoke` (`1/1`), `test:real-testing` (`12/12`), `mdl-test` (`8/8`) vs `ec509b6` |
| `F-23` | Removed all automatic release deletion from `gh-release-deps.mjs` and `publish-release.mjs`; preserved failed/ambiguous drafts with manual recovery instructions and `releaseId`. | `node scripts/test-publish-release.mjs` (`20/20`, 0 auto-deletions) |
| `F-24` | Eliminated silent `inventory`/`completeness` truncation in `reporters.ts`; added `diagnosticTruncated` and `REPORT_SIZE_LIMIT_EXCEEDED` (exit `3`) when required report exceeds `16 MiB`. | `cli.test.ts` `M7.2.3 F-21` / `F-24` assertions |
| `F-25` | Recorded full `G01`–`G17` & `F-17`–`F-25` acceptance matrix in [ACCEPTANCE.md](ACCEPTANCE.md) and re-verified downstream + 9-artifact dry-run against `ec509b6`. | Full local suite + 9-artifact dry-run + hosted CI |

---

## Remaining Limitations & Technical Debt

- **macOS (`UNVERIFIED`):** `macos-15` hosted runners remain disabled due to provisioning failures (`mdl-racket` `TD-09`); macOS runtime, CLI, and VS Code integration remain explicitly `UNVERIFIED`.
- **Upstream `mdl-racket#246` merged (`ec509b6`):** `runtime-compatibility.json` `testing` pin is updated to `ec509b6a4f895f9eef99eaff1b7516c5a3c9bfe7` and re-verified downstream, while `sources.lock.json` (`f17e7b9`), `listener` (`84eb824`), and `debugger` (`450f2ab`) remain preserved.
- **Single-user local trust boundary:** Workspace Trust authorizes execution (`0` evaluation in static paths or Restricted Mode), not OS-level sandboxing; cumulative allocation bounds across loops remain tracked under `mdl-racket#120` / `docs/RESOURCE-SAFETY.md`.
