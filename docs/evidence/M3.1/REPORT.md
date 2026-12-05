# M3.1 Production Stabilization Report (`0.3.1`)

- **Verification Status**: `PASS` (all local & hosted CI gates passed; maintainer merge & release tag pending authorization — not yet `released`)
- **Baseline commit**: `a3e2d23f1d4642f5e88cfc650b81c9ec60e89b60` (`main`)
- **Branch / PR**: `m3.1-production-stabilization` ([PR #1](https://github.com/quaat/mdl-vscode/pull/1))
- **Code-bearing / Evidence commits**:
  - Prior code baseline `8a83964`: passed hosted CI ([run 47300766719](https://github.com/quaat/mdl-vscode/actions/runs/47300766719), [run 47300766735](https://github.com/quaat/mdl-vscode/actions/runs/47300766735), [run 47300766721](https://github.com/quaat/mdl-vscode/actions/runs/47300766721)).
  - Code-bearing & test-fix commit `5163149`: replaced fixed 300ms delay in `suite.test.ts` with deterministic bounded readiness polling; passed all 6 hosted CI checks including two consecutive `macos-15` runs:
    - **CI** (`ubuntu-24.04` Node 20/22, `windows-2022` Node 22, `macos-15` Node 22 — initial + rerun): `PASS` — https://github.com/quaat/mdl-vscode/actions/runs/47314411834
    - **Differential Conformance**: `PASS` — https://github.com/quaat/mdl-vscode/actions/runs/47314411887
    - **MDL Lint Example**: `PASS` — https://github.com/quaat/mdl-vscode/actions/runs/47314411923
- **Target version**: `0.3.1`
- **Upstream pinned corpora** (`sources.lock.json`):
  - `mdl_docs`: `89707367b951ea79bedc71f51ab213886e0f62ce`
  - `mit_zork`: `d94501340842e006791fce0757dc0043b8ec8916`
  - `mdlzork`: `bdcd4a671b4707f7acad5a2e3aa3cc9f51bf19b3`
  - `mdl_racket`: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`
  - `mdl_websrv`: `04f6299d1b98a6536e602b0de56d96f48125470c`

## Summary of Changes

1. **Filesystem security & resource admission (`fsPolicy.ts`, `glob.ts`, `fload.ts`, `workspace.ts`, `cli.ts`)**:
   - Unified filesystem admission policy enforcing canonical containment within authorized roots, per-segment `fs.lstatSync` symlink/junction checks *before* `realpathSync`, `O_NOFOLLOW | O_NONBLOCK` + `fstatSync`, pre-allocation size checks, bounded chunked reads, fatal UTF-8 decoding, and post-read canonical containment re-verification.
   - Linear-time DP non-backtracking glob matcher (`glob.ts`) shared across `@mdl-tools/workspace` and `@mdl-tools/lint`.
   - Consistent lifecycle resource caps (`maxFiles`, `maxTotalBytes`, `HARD_MAX_INDEX_SYMBOLS`, `HARD_MAX_CONFIG_BYTES`, `HARD_MAX_DIR_ENTRIES`), rescan stale-entry pruning, monotonic `scanGeneration` cancellation for `indexRootAsync`, reverse `FLOAD` dependency tracking, and modern `FLOAD` paths with spaces.
2. **Shared configuration & CLI/LSP parity**:
   - Added `MDL-WSP-001/002/003` to `KNOWN_RULE_IDS` and `validatePartialConfig` in `@mdl-tools/analysis`.
   - Contributed `packages/vscode-mdl/schemas/mdl.project.schema.json`.
   - Added explicit-only `middleware.workspace.configuration` in `extension.ts` + per-root config pulls & `MDL-WSP-003` diagnostics in `server.ts`.
   - Added `mdl.project.json` auto-discovery, `--no-project`, and unified admission/glob filtering to `mdl-lint`.
3. **Semantic & navigation correctness**:
   - Added `trailerStartOffset` on `AtomToken`, fixed `GDECL`/`MANIFEST` declarations (`isManifest`), enforced local vs global isolation in `findDefinitions`/`findReferences`, fixed mutable globals not being marked `readonly`, fixed mid-token/trailer/case-sensitive completions and ambiguous hover signatures, added `mdl.inspectCandidates` LSP command, and made `DocumentSymbol` iterative & bounded.
4. **Performance, VS Code & release pipeline**:
   - Debounced LSP `didChangeContent` with on-demand flush, coalesced `onDidChangeWatchedFiles`, `onShutdown` cleanup, `virtualWorkspaces: "limited"`, watcher disposal, OutputChannel + startup error notification.
   - Added `.github/workflows/release.yml`, `scripts/lint-codebase.mjs`, `scripts/verify-release-version.mjs`, `scripts/verify-package-contents.mjs`, `scripts/test-release-guards.mjs`, and `docs/INSTALL.md`.

## Verification Gates

| Gate | Command | Result | Notes |
| --- | --- | --- | --- |
| Clean build | `npm run build` | `PASS` | All 7 packages + TextMate grammar |
| Codebase lint & typecheck | `npm run lint:codebase` | `PASS` | `v0.3.1`, 7 packages `tsc --noEmit`, zero forbidden APIs or raw `any` |
| Strict unit/corpus/grammar tests | `MDL_CI_STRICT=1 npm test` | `PASS` | 70 workspace unit tests + grammar freshness + 108/108 corpus balanced |
| Differential conformance | `MDL_CI_STRICT=1 npm run test:differential` | `PASS` | `0 MISMATCH` (108 corpus + 312 reader-valid manual blocks; Racket `v9.3 [cs]`) |
| Historical corpus false positives | `MDL_CI_STRICT=1 node scripts/measure-false-positives.mjs` | `PASS` | 108 valid corpus files: `totalErrors=0`, `totalWarnings=6` (`MDL-DYN-002`) |
| VS Code integration (`1.90.2` + `1.96.4` + Restricted Mode) | `npm run test:integration` | `PASS` | `7/7 passing` on both `1.90.2` and `1.96.4` + Restricted Mode `isTrusted=false` |
| Benchmarks (8 workloads) | `node --expose-gc scripts/bench-m3.1.mjs` | `PASS` | See [PERFORMANCE.md](PERFORMANCE.md) |
| Release guards & package allowlists | `node scripts/test-release-guards.mjs && node scripts/verify-package-contents.mjs` | `PASS` | VSIX (13 entries), lint tgz (4), lsp tgz (4) |
| Artifact smoke tests | `smoke-vsix.mjs`, `smoke-lint-pkg.mjs`, `smoke-lsp-pkg.mjs` | `PASS` | `0.3.1` `smoke-vsix.mjs` verified VSIX archive entries and CLI install (`--list-extensions`); packaged VSIX runtime activation gate is added in M4 (`0.4.0`) |
| Dependency audit | `npm audit --omit=dev` | `PASS` | `0 vulnerabilities` |
| Independent adversarial review | `codex exec --sandbox read-only` (`gpt-6.2-sol`) | `PASS` (all code/security Highs resolved) | See [INDEPENDENT-REVIEW.md](INDEPENDENT-REVIEW.md) |
