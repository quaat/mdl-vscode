# M7.2.3 Acceptance Checklist (`G01`–`G17` & `F-17`–`F-25`)

- **Consolidated upstream `mdl-racket` merge commit:** `ec509b6a4f895f9eef99eaff1b7516c5a3c9bfe7` (`quaat/mdl-racket#246` merged to `main`)
- **Downstream PR:** [`quaat/mdl-vscode#13`](https://github.com/quaat/mdl-vscode/pull/13) (`feat/m7.2.2-prod-hardening`)
- **Preserved pins:** `sources.lock.json` `readerOracle` = `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`; `runtime-compatibility.json` `listener` = `84eb824096458d48a071c5ed8888b5506e86384b`, `debugger` = `450f2ab5e72d3489e0b27ecdb3cddc183b02a7ee`

## Program Gates (`G01`–`G17`)

| Gate | Requirement | Status | Evidence |
|---|---|---|---|
| `G01` | Upstream `mdl-racket#246` reviewed & merged (`ec509b6`) | `PASS` | `quaat/mdl-racket#246` (`10/10` CI PASS) merged -> `ec509b6` |
| `G02` | `runtime-compatibility.json` `testing` pin advanced to merge commit; other pins preserved | `PASS` | `runtime-compatibility.json` `testing.commit` = `ec509b6a4f895f9eef99eaff1b7516c5a3c9bfe7` |
| `G03` | `sources.lock.json` `readerOracle` preserved & differential conformance green | `PASS` | `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` unchanged |
| `G04` | Release publication uses `-F draft=false` & injectable executor test | `PASS` | `scripts/lib/gh-release-deps.mjs` + `scripts/test-publish-release.mjs` (`20/20`) |
| `G05` | Release ownership established directly from creation response (no tag inference) | `PASS` | `scripts/lib/publish-release.mjs` + scenario 18 |
| `G06` | Duplicate, unexpected, mismatched remote assets rejected | `PASS` | `verifyRemoteInventory` + scenarios 16–17 |
| `G07` | Zero automatic release deletion; failed/ambiguous drafts preserved with manual recovery | `PASS` | `F-23`: `scripts/lib/gh-release-deps.mjs`, `publish-release.mjs`, scenarios 8, 10, 15, 20 |
| `G08` | Suite-wide monotonic deadline (`performance.now()`) shared across probe, discovery, exec | `PASS` | `F-19`: `nativeTestProtocol.ts`, `discovery.ts`, `nativeTestPlan.ts`, `testService.ts` |
| `G09` | Aggregate suite output budget enforced during collection (`empty`/`truncated`/`omitted`) | `PASS` | `F-20`: `enforceAggregateOutcomeOutput`, `DEFAULT_MAX_SUITE_OUTPUT_BYTES` |
| `G10` | `16 MiB` JSON ceiling guaranteed without silent inventory/completeness truncation | `PASS` | `F-21` + `F-24`: `reporters.ts`, `cli.ts`, `cli.test.ts` (`REPORT_SIZE_LIMIT_EXCEEDED`, exit `3`) |
| `G11` | Console, JSON, and JUnit XML validated under 220-case / Unicode stress | `PASS` | `verify-junit-consumer.mjs` (`4` suites, `236` cases) + `cli.test.ts` |
| `G12` | Upstream BC/CS allocation & parameter guards verified without semantic regression | `PASS` | `F-22`: `allocation_guard_test.rkt` + `logical_gc_test.rkt` (`638/638`) |
| `G13` | All 9 release artifacts packaged & smoke-tested offline | `PASS` | `verify-package-contents.mjs`, 6 smoke scripts (`13/13` Emacs ERT), `SHA256SUMS` |
| `G14` | All real-runtime, real-testing, and compat-smoke gates pass against `ec509b6` | `PASS` | Re-executed post-merge against `ec509b6` |
| `G15` | macOS status explicitly documented as `UNVERIFIED` | `PASS` | `README.md`, `docs/STATUS.md`, `mdl-racket/docs/TECHNICAL-DEBT.md` (`TD-09`) |
| `G16` | Independent adversarial review completed & all Critical/High/Medium findings closed | `PASS` | [INDEPENDENT-REVIEW.md](INDEPENDENT-REVIEW.md) (`ca561238` + `F-23`–`F-25` closure review) |
| `G17` | `mdl-vscode#13` green (`19/19`) and ready / merged for M7.3 | `PASS` | Verified on final consolidated revision |

## Finding Dispositions (`F-17`–`F-25`)

| Finding | Summary | Status |
|---|---|---|
| `F-17`, `F-18` | `-F draft=false`, injectable `gh` CLI tests, direct ID ownership, asset/identity/SHA verification | `PASS` |
| `F-19` | Shared monotonic suite deadline across probe, discovery, and execution + cleanup bound separation | `PASS` |
| `F-20` | Aggregate suite output retention budget & empty/truncated/omitted distinction | `PASS` |
| `F-21` | `16 MiB` JSON ceiling with `REPORT_SIZE_LIMIT_EXCEEDED` and exit `3` | `PASS` |
| `F-22` | `mdl-racket#246` BC/CS verification, merge (`ec509b6`), and `testing` pin advancement | `PASS` |
| `F-23` | Zero automatic release deletion; preserved drafts/ambiguous releases with manual recovery | `PASS` |
| `F-24` | Zero silent `inventory`/`completeness` truncation; `diagnosticTruncated` flags & exit `3` overflow | `PASS` |
| `F-25` | Complete `M7.2.3` acceptance evidence & re-verified downstream gates on `ec509b6` | `PASS` |
