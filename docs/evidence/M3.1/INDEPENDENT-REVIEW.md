# M3.1 Independent Adversarial Review (`0.3.1`)

- **Reviewer**: OpenAI Codex CLI (`codex exec --sandbox read-only`, model `gpt-6.2-sol`, provider `azure`, session `01a24029-e229-7951-84d7-c1e93b148a5d` + follow-up re-verifications `01a24031-1e8c-77b2-9841-aa6187f2a2d8`, `01a24035-4eda-7583-a644-314339911d67`, `01a24036-d84c-7fd0-bcde-2727d25ec9a7`).
- **Initial audit**: 28 findings (`0 Critical`, `6 High`, `17 Medium`, `5 Low`).

## High Findings & Dispositions

| ID | Severity | Files | Summary & Reproduction | Resolution & Regression Test | Final Status |
| --- | --- | --- | --- | --- | --- |
| `M31-REV-01` | High | `fsPolicy.ts`, `workspace.ts`, `SECURITY.md` | Async scan & admission checked paths before opening without post-read re-verification; POSIX FIFO could block before `fstatSync`. | Added `readBoundedRegularFileWithinRoot` with `O_NOFOLLOW \| O_NONBLOCK` and post-read canonical containment check in `indexRoot`, `indexRootAsync`, `admitWorkspaceDiskFile`, and `readProjectConfigFile`; documented Node.js `openat` limitation in `SECURITY.md`. | **Mitigated** (0 High code issues; residual OS `openat` race documented) |
| `M31-REV-02` | High | `packages/mdl-lint/src/cli.ts` | `mdl-lint` bypassed bounded admission and parent-dir symlink checks on targets/configs. | Added `hasSymlinkParent` (all ancestors, POSIX-safe separators) on file targets, directory targets, and discovered/explicit configs, plus `readBoundedRegularFile` enforcing `min(maxBytesLimit, remainingBudget)`. Tested in `lint.test.ts`. | **Resolved** (downgraded to resolved/no High remaining) |
| `M31-REV-03` | High | `packages/mdl-workspace/src/workspace.ts` | Removing and re-adding a root during `indexRootAsync` could reuse `scanGeneration` and resurrect stale entries. | Added monotonic `nextScanGeneration` on `WorkspaceIndex` and checked `expectedGen` after every yield and before writes/reconciliation. Tested in `workspace.test.ts`. | **Resolved** (Codex re-verified `PASS`) |
| `M31-REV-04` | High | `packages/mdl-workspace/src/workspace.ts` | Symbol cap used per-scan snapshot and overlays bypassed `HARD_MAX_INDEX_SYMBOLS` + retained oversized text. | Checked live `rootUsageStats(...).symbols` before commits across `indexRoot`, `indexRootAsync`, `upsertDiskFile`, `closeOverlay`, and `openOverlay`/`updateOverlay`; cleared `text` when `tooLarge`. | **Resolved** (Codex re-verified overlay cap & capacity reuse) |
| `M31-REV-05` | High | `projectConfig.ts`, `workspace.ts` | Duplicate `sourceRoots` (10,000 copies) & non-matching scans could amplify synchronous work. | Deduplicated & capped `sourceRoots` (`32`) and globs (`64`); added entry/time-based yields in `indexRootAsync`. Tested in `workspace.test.ts`. | **Resolved** (Codex re-verified `PASS`) |
| `M31-REV-06` | High | `.github/workflows/release.yml` | `validate-tag` ran `lint:codebase` before `npm run build`; `publish-release` used `dist/*` without tag-commit verification. | Added `npm run build` before `lint:codebase`; explicit asset upload/publish; `--draft --verify-tag` -> `POST_SHA == PROV_SHA` check -> delete draft on mismatch -> `gh release edit --draft=false`. Residual server-side tag immutability requires a GitHub Tag Protection Ruleset on `v*.*.*`. | **Mitigated** (workflow atomic draft-then-promote verified; GitHub tag ruleset documented as maintainer action) |

## Selected Medium/Low Findings Resolved in M3.1

- `M31-REV-07`: Ancestor `exclude` checks (`src/excluded` excluding `src/excluded/x.mdl`) added to `isEligibleRelPath` + regression test.
- `M31-REV-08`: `upsertDiskFile` evicts stale disk entries when a file becomes a symlink or fails admission + regression test.
- `M31-REV-11`: `validateProjectConfig` and `cli.ts` validate glob patterns upfront + regression test.
- `M31-REV-16`: Fixed `isInsideRoot` so `..legal.mdl` is admitted + regression test.
- `M31-REV-17`: Restored `!` prefix on leading `!-FOO` in `lexer.ts` to match `mdl/parser.rkt` (`0 MISMATCH` in differential conformance).
- `M31-REV-22`: `ensureAnalyzed` schedules diagnostic publication when consuming `dirtyDocs`.
- `M31-REV-26` & `M31-REV-28`: Explicit release asset list and `0.3.1` `README.md`/`CHANGELOG.md` packaged in VSIX.

## Remaining Non-Blocking Backlog (Medium/Low)

- `M31-REV-09`, `M31-REV-10`, `M31-REV-12`, `M31-REV-13`, `M31-REV-14`, `M31-REV-15`, `M31-REV-18`, `M31-REV-19`, `M31-REV-20`, `M31-REV-21`, `M31-REV-23`, `M31-REV-24`, `M31-REV-25`, `M31-REV-27`: tracked for M4/post-M3.1 polish.
