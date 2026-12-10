# M7.2.2 Independent Adversarial Review

## Reviewer Execution & Environment Note

- **Primary attempted tool:** `codex exec --sandbox read-only --add-dir /home/thomas/project/quaat/.worktrees/mdl-racket-m722 ...`
  - **Outcome:** `BLOCKED` (auth error: `codex_login::auth::manager: Failed to refresh token: Your access token could not be refreshed. Please log out and sign in again.` / `HTTP 401 unauthorized_unknown`). Process was terminated after failing to authenticate.
- **Fallback executed:** Isolated read-only `research` subagent (`9f8a08a0-55ae-4ff9-964f-b5797d84d96e`, Role: `M7.2.2 Independent Adversarial Reviewer`) inspecting `git diff main` in `mdl-vscode` (`feat/m7.2.2-prod-hardening`) and `git diff af4f7fa..74359b1` in `quaat/mdl-racket#246` (`feat/m7.2.2-resource-safety`).

---

## Findings and Dispositions

| ID | Severity | Location | Finding Summary | Disposition |
|---|---|---|---|---|
| `M722-REV-01` | **CRITICAL** | `scripts/publish-release.mjs`, `scripts/lib/publish-release.mjs` | GitHub REST `GET /releases/tags/{tag}` only returns published (non-draft) releases and 404s for drafts, causing `createDraftRelease` and `getReleaseByTag` to miss drafts, leave orphaned drafts, and silently skip `verifyRemoteInventory` when `assets` is missing. | **FIXED** — Added paginated `--slurp` `releases?per_page=100` fallback for draft lookup, targeted `PATCH /releases/{id}` (`draft=false`), rejected missing `draftObj.assets`, and added regression scenario 15 in `scripts/test-publish-release.mjs`. |
| `M722-REV-02` | **MEDIUM** | `packages/mdl-test/src/reporters.ts` | `formatJsonReport` truncated `stdout`/`stderr` to `1024` chars on overflow without re-checking `MAX_SERIALIZED_REPORT_BYTES` (`16 MiB`), leaving thousands of outcomes able to exceed `16 MiB`. | **FIXED** — Added second byte-size check; strips `stdout`/`stderr` to `""` (`outputTruncated: true`) and caps `message` to 256 chars when compacted JSON still exceeds `16 MiB`. |
| `M722-REV-03` | **LOW** | `packages/mdl-runtime/src/nativeTestPlan.ts` | `suiteDeadlineMs` expiry check ran before `abortedByInfrastructure` / `options.signal?.aborted`, masking prior infrastructure failures or cancellation as `"timeout"`. | **FIXED** — Reordered checks so `abortedByInfrastructure` and cancellation precede `suiteDeadlineMs`. |
| `M722-REV-04` | **LOW** | `.github/workflows/ci.yml` (`real-listener`) | `smoke-emacs-pkg.mjs` skipped Emacs byte-compile/ERT in jobs without `emacs`, while `real-listener` installed `emacs-nox` and only ran checkout tests. | **FIXED** — Added `node scripts/package-emacs.mjs && node scripts/smoke-emacs-pkg.mjs` after `make -C integrations/emacs test` in `real-listener`. |

## Verified Clean Areas

- **Workstream B (`mdl-repl`, `mdl-emacs` packaging):** `@mdl-tools/*` workspace packages live in `devDependencies` of `packages/mdl-repl/package.json` and bundle cleanly via `esbuild`; `verify-package-contents.mjs` and `generate-provenance.mjs` enforce strict 9-artifact allowlists and `readerOracle` vs `runtime-compatibility.json` pin separation.
- **Workstream C (`mdl/runtime/core.rkt`):** `check-allocation-limit` accepts `#f` and exact positive integers (`exact-integer?`, `> 0`) while rejecting `0`, negative numbers, inexact floats, `+inf.0`, `-inf.0`, `+nan.0`, complex numbers, strings, booleans, lists, and symbols.
- **Workstreams E, F, G:** Zero mutations to `sources.lock.json` (`f17e7b9`), M4 evidence preserved, no M7.3 implementation code added, and macOS consistently marked **`UNVERIFIED`**.
