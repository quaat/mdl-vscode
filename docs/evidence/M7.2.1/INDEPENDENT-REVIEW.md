# M7.2.1 Independent Adversarial Review Report

**Reviewer:** `M7.2.1 Independent Adversarial Reviewer` (isolated read-only `research` subagent)
**Scope:** `feat/m7.2-native-testing-cli` (`mdl-vscode` M7.2.1 consolidation) and `fix/issue-120-pre-alloc-guard` (`mdl-racket#245`)
**Date:** 2026-12-09

## 1. Verdict

- **Critical / High findings:** `0`
- **Medium findings:** `1` (resolved)
- **Low findings:** `4` (`3` resolved, `1` accepted/verified via `sha256sum -c` & `verifyRemoteInventory`)

## 2. M7.2.1 `mdl-vscode` Findings & Dispositions

| ID | Severity | Finding | Disposition |
| --- | --- | --- | --- |
| `M721-REV-01` | Medium | `sha256File` and `discoverNativeTestsRuntime` in `packages/mdl-runtime/src/nativeTestPlan.ts` used raw `fs.readFileSync` instead of `readBoundedRegularFile`. | **Fixed:** Replaced with `readBoundedRegularFile(..., HARD_MAX_FILE_SIZE)` so `O_NOFOLLOW`, regular-file, size, and fatal UTF-8 checks apply consistently even for direct callers. |
| `M721-REV-02` | Low | `cli.ts` `--list --list-mode runtime` checked `listRes.error.status` before `completeness.unreadablePaths`/`encodingErrors`, potentially exiting `1` instead of `3` when both occurred. | **Fixed:** `cli.ts` now checks `completeness.cancelled`, `unreadablePaths`, and `encodingErrors` (`exit 3`) before `listRes.error.status`. |
| `M721-REV-03` | Low | `terminateTree` in `nativeTestProtocol.ts` assigned `cleanupPromise` after synchronous executor invocation, creating a theoretical race with synchronous mock `killProcessTree` adapters. | **Fixed:** `cleanupPromise` is now assigned before invoking `adapter.killProcessTree`. |
| `M721-REV-04` | Low | `discoverProjectTestFiles` directory walk did not unconditionally skip `.git` and `node_modules` like `@mdl-tools/workspace` `isEligibleRelPath`. | **Fixed:** Added explicit `.git` / `node_modules` skip in `testService.ts`. |
| `M721-REV-05` | Low | `verifyDistChecksumsAndProvenance` in `scripts/lib/publish-release.mjs` checks the 5 package archives in `SHA256SUMS` while `sha256sum -c SHA256SUMS` and `verifyRemoteInventory` check `PROVENANCE.json`. | **Accepted (verified):** `release.yml` runs `sha256sum -c SHA256SUMS` (covering `PROVENANCE.json`) and `verifyRemoteInventory` checks all 7 remote assets. |

## 3. Upstream `mdl-racket#245` (Issue #120) Review

- **Reviewer:** `Issue #120 Allocation Reviewer` (isolated read-only `research` subagent)
- **Findings:** `0` Critical/High/Medium; `1` Low (`mdl-check-pre-allocation!` cumulative `(+ used words-needed) > fix-max` check could trigger before `DIVERT-AGC`/`GC` near `fix-max`).
- **Disposition:** **Fixed** before push (`ceb7114`): `mdl-check-pre-allocation!` checks `(> words-needed fix-max)` pre-allocation and leaves cumulative `(+ used words-needed)` to `mdl-track-allocation!` post-GC.
