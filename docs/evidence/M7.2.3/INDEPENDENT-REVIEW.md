# M7.2.3 Independent Adversarial Review

- **Reviewer:** Isolated read-only `research` subagent (`ca561238-9cfa-4761-a733-304c914348d2`, Role: `M7.2.3 Independent Adversarial Reviewer`)
- **Target Scope:**
  - `quaat/mdl-vscode#13` (`F-17`–`F-21`): `scripts/lib/gh-release-deps.mjs`, `scripts/lib/publish-release.mjs`, `scripts/publish-release.mjs`, `scripts/test-publish-release.mjs`, `packages/mdl-runtime/src/{nativeTestProtocol.ts,discovery.ts,nativeTestPlan.ts,testService.ts}`, `packages/mdl-test/src/{reporters.ts,cli.ts}`, `docs/TESTING-CLI.md`
  - `quaat/mdl-racket#246` (`F-22`, worktree `/home/thomas/project/quaat/.worktrees/mdl-racket-m722` @ `74359b1`): `mdl/runtime/core.rkt`, `tests/allocation_guard_test.rkt`, `docs/RESOURCE-SAFETY.md`, `docs/TECHNICAL-DEBT.md`

---

## Summary Result

- **Critical findings:** `0`
- **High findings:** `0`
- **Medium findings:** `2` (both fixed and regression-tested)
- **Low findings:** `3` (all fixed and verified)
- **Upstream `quaat/mdl-racket#246` (`F-22`) findings:** `0` (all BC/CS allocation guards, initializer non-execution, `fix-max` arithmetic, and `DIVERT-AGC`/`BLOAT` accounting verified clean)

---

## Findings and Dispositions

| ID | Severity | Location | Finding Summary | Disposition |
|---|---|---|---|---|
| `M723-REV-01` | **Medium** | `scripts/lib/gh-release-deps.mjs` | If `uploadAssets` failed inside `createDraftRelease`, `publishRelease` had not yet stored `ownedDraftId`, leaving an orphaned draft blocking subsequent runs. | **FIXED** — Added `try/catch` in `createDraftRelease` to delete `created.id` on upload/refetch failure before rethrowing; verified in scenario 20 of `scripts/test-publish-release.mjs`. |
| `M723-REV-02` | **Medium** | `packages/mdl-test/src/reporters.ts` | `formatJsonReportSafe` Pass 2/3 did not compact `completeness` arrays or `inventory`, used UTF-16 `.length` in `estimateVariableFieldBytes`, and did not cap `suiteId` in `errPayload`. | **FIXED** — Added `capCompleteness(100, 256)`, bounded Pass 3 `inventory`, conservative `chars * 3` UTF-8 estimate, and `suiteId` capping. |
| `M723-REV-03` | **Low** | `scripts/lib/publish-release.mjs` | `publishRelease` accepted `created.id` without positive-integer validation and allowed `created.tag_name === undefined`. | **FIXED** — Enforced `Number.isInteger(created.id) && created.id > 0 && created.tag_name === tag`. |
| `M723-REV-04` | **Low** | `packages/mdl-runtime/src/testService.ts` | `listProjectTests` mapped per-file discovery `timeout` into `"discovery-failure"` instead of `"timeout"`. | **FIXED** — Preserved `disc.error.status === "timeout" ? "timeout" : ...`. |
| `M723-REV-05` | **Low** | `packages/mdl-test/src/cli.ts` | `--list --reporter json` used raw `JSON.stringify` without enforcing `MAX_SERIALIZED_REPORT_BYTES`. | **FIXED** — Added `formatBoundedListJson` enforcing `MAX_SERIALIZED_REPORT_BYTES` (`16 MiB`) with `REPORT_SIZE_LIMIT_EXCEEDED` and exit `3`. |

---

## Targeted Closure Review (`F-23`–`F-25` & `ec509b6` Pin Advancement)

- **Reviewer:** Isolated read-only `research` subagent (`beb8ba55-85f8-4564-9c33-0eb222f3d5c1`, Role: `M7.2.3 Closure Targeted Reviewer`)
- **Result:** `0` Critical, `0` High, `1` Medium (stale wording in `REPORT.md`), `2` Low (stale JSDoc comment in `publish-release.mjs`; `reconcileExisting` wrapping message on partial upload).
- **Dispositions:** Updated `REPORT.md` (`F-17`/`F-18` summary, `F-17`–`F-25` heading, `ec509b6` merged status) and `publish-release.mjs` JSDoc invariants; verified zero automatic `DELETE` paths remain.
