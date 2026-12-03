# M1.1 Stabilization & Formal M1 Acceptance Report

- **Gate Status**: `PASS` (all local and hosted multi-platform CI gates green)
- **Verified Commit**: `0afa48eea3c388a83c21386807ffdc8ca3da1f47`
- **Hosted CI Run**: https://github.com/quaat/mdl-vscode/actions/runs/47093053152 (`success`: `ubuntu-24.04` Node 20 & 22, `windows-2022` Node 22, `macos-15` Node 22)
- **Hosted Differential Conformance Run**: https://github.com/quaat/mdl-vscode/actions/runs/47093053355 (`success`: Racket 8.10 BC, `MDL_CI_STRICT=1`)
- **Upstream Proposal Issue**: https://github.com/quaat/mdl-racket/issues/237 (`MDL-RACKET-0001`)

## Stabilization Summary

1. **Cross-platform CI (`47088543368` -> `47093053152`)**:
   - Replaced single-quoted shell glob in `package.json` `test:grammar` with portable `scripts/test-grammar.mjs` (fixes Windows `cmd.exe` `ERROR no test cases found`).
   - Added `shell: process.platform === "win32"` for `vsce.cmd` in `scripts/package-vsix.mjs`.
   - Migrated macOS runner from deprecated `macos-14` (`macos-14-arm64-us-default` unsupported) to `macos-15`.
   - Enabled `MDL_CI_STRICT=1` in both `ci.yml` and `conformance.yml` so missing prerequisites, corpora, or unexpected skips fail closed.
2. **Linear Complexity & Hard Ceilings**:
   - Eliminated superlinear behavior on leading-dot `.` (`O(1)` non-digit rejection), `readAtomRun` / `splitPnameAndTrailers` (slice/cursor), unmatched closers (`openCounts` `O(1)` check), and `nodeAt` / `innermostOpenContainerAt` / `indent.ts` (`O(log N)` binary search with half-open `[start, end)` ranges).
   - Added hard ceilings independent of config: `HARD_MAX_FILE_SIZE = 8_388_608`, `HARD_MAX_TOKENS = 2_000_000`, `HARD_MAX_DIAGNOSTICS = 2_000` (`diagnosticsTruncated` flag).
   - Verified linear scaling at `10k`, `40k`, and `160k` in isolated child process (`scripts/run-adversarial.mjs`).
3. **Expanded Conformance**:
   - Added `quaat/mdl-websrv` (`04f6299d1b98a6536e602b0de56d96f48125470c`) to `sources.lock.json`.
   - Classified 756 manual code blocks (`manual-blocks-classification.json`): 312 `reader-valid`, 21 `reader-expected-error`, 129 `transcript`, 26 `partial-fragment`, 268 `prose-or-diagram`.
   - Differential conformance (`MDL_CI_STRICT=1`): 108 corpus files (`106 agree`, `2` documented divergence D-03, `0 MISMATCH`) + 312 `reader-valid` manual blocks (`291 agree`, `21` strengthened error-category match, `0 MISMATCH`).
4. **Object-Aware Commenting & Security**:
   - Extracted `comment-core.ts` with symmetric toggling (including `String` objects), cursor-only vs non-empty selection safety, non-MDL refusal, and 2-toggle exact byte-for-byte reversibility (12 unit tests).
   - Added bounded LRU `ParseCache` (`maxEntries=32`, `maxTotalChars=16_777_216`), `onDidChangeConfiguration` invalidation, `http:`/`https:` URL validation in `manual.ts`, `scripts/smoke-vsix.mjs`, and real Restricted Mode VS Code integration test (`isTrusted === false`, passing).
