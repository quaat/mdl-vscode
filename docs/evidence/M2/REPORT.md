# M2 Shared Language Intelligence & Verification Report

- **Gate Status**: `PASS`
- **Release Candidate Version**: `0.2.0`
- **Verified Commit**: `db06796` (on top of `79efba8` M2E RC)
- **Hosted CI Run**: https://github.com/quaat/mdl-vscode/actions/runs/47112336593 (`success`: `ubuntu-24.04` Node 20, `ubuntu-24.04` Node 22, `windows-2022` Node 22, `macos-15` Node 22)
- **Hosted Differential Conformance Run**: https://github.com/quaat/mdl-vscode/actions/runs/47112336350 (`success`: Racket 8.10 BC, `MDL_CI_STRICT=1`)

## Deliverables & Verification Summary

1. **M2A — Machine-Readable Language Registry (`@mdl-tools/registry`)**:
   - Generated `packages/mdl-registry/data/registry.json` via `scripts/build-registry.mjs` from pinned `mdl_docs` (Appendix 2, Appendix 3, Appendix 8) and `mdl_racket` coverage evidence.
   - Accounts for **275** Appendix 2 subroutines (`SUBR`/`FSUBR`) and **63** Appendix 3 predefined types with `TYPEPRIM`, applicable/structured/evaluation/reader flags, pinned manual references, and conservative runtime compatibility statuses.
   - Unit & freshness tests: `packages/mdl-registry/test/registry.test.ts` (`2 passing`).

2. **M2B — Shared Semantic Analysis (`@mdl-tools/analysis`)**:
   - Pure, non-evaluating, editor-independent analyzer over `@mdl-tools/syntax` CSTs and `@mdl-tools/registry`.
   - Models `DEFINE`/`FUNCTION`, `PROG`/`REPEAT`, `SET`/`SETG`, `GDECL`/`MANIFEST`, quoted objects, unevaluated `FSUBR` arguments, `DEFMAC`, OBLIST trailers (`!-`), dynamic bindings (`%`/`%%`), and `MDL-CMP-*` runtime compatibility notices ([docs/DIAGNOSTICS.md](../../DIAGNOSTICS.md), [docs/RUNTIME-COMPATIBILITY.md](../../RUNTIME-COMPATIBILITY.md)).
   - Unit tests: `packages/mdl-analysis/test/analysis.test.ts` (`10 passing`).
   - Corpus false-positive gate (`scripts/measure-false-positives.mjs` -> [corpus-false-positives.json](corpus-false-positives.json)): **0** false-positive errors across all **108** corpus files.

3. **M2C — Editor Language Intelligence (`packages/vscode-mdl`)**:
   - Wired `AnalysisManager` (bounded LRU cache, `onDidChangeConfiguration` invalidation, debounced updates, versioned stale-result suppression, hard size/token/diagnostic ceilings) and `providers.ts` (diagnostics, hover, completion, signature help, document symbols).
   - Verified in real VS Code `1.90.2` Electron integration tests in both standard and Restricted Mode (`test/integration/suite.test.ts`, `test/integration/restricted.test.ts`: `7 passing`).

4. **M2D — Standalone MDL Linter (`@mdl-tools/lint`)**:
   - Implemented `mdl-lint` CLI (`packages/mdl-lint/src/cli.ts`), bundled self-contained `dist/cli.js` via `esbuild`, supporting `text`, `json`, and `sarif` output, `--strict`, `--fail-on`, `--max-file-size`, `--quiet`, `--format`, and deterministic exit codes (`0`/`1`/`2`).
   - Verified editor/CLI diagnostic parity in `packages/mdl-lint/test/lint.test.ts` (`3 passing`) and offline tarball install smoke test (`scripts/smoke-lint-pkg.mjs`).
   - Added example workflow `.github/workflows/example-mdl-lint.yml`.

5. **M2E — Independent Review, Performance & Release Artifacts**:
   - Independent read-only subagent review (`M2 Independent Reviewer`, conversation `2b1acbad-e5d1-426b-8090-e3c4541f3192`; `codex exec` unavailable due to expired token `HTTP 401`) recorded **8** findings (0 Critical, 1 High, 4 Medium, 3 Low) plus 1 packaging fix; all resolved tests-first in [INDEPENDENT-REVIEW.md](INDEPENDENT-REVIEW.md).
   - Performance benchmark (`scripts/bench-m2.mjs` -> [PERFORMANCE.md](PERFORMANCE.md)): `analyzeDocument` averages `0.0481 ms` on 58-char sample and `25.93 ms` on 116,000 chars (2,000 functions); hover/completion/signature help average `< 0.002 ms`.
   - Local full verification (`53 passing` unit tests across all 5 packages, grammar freshness PASS, 108/108 corpus grammar balanced, differential conformance `0 MISMATCH`, 7/7 VS Code integration + Restricted Mode PASS):
     - VSIX artifact: `dist/mdl-language-0.2.0.vsix` (SHA-256 `7f03c991b6b738e2252674c5e6d7eee9176482fc493b424279f750056b1c96af`) — `scripts/smoke-vsix.mjs` PASS.
     - Linter tarball: `dist/mdl-tools-lint-0.2.0.tgz` (SHA-256 `376f63cbc6ca158d1478654b2c805fd4307381935ab4a6576eaaf5d742602c0d`) — `scripts/smoke-lint-pkg.mjs` PASS.
