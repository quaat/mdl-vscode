# Milestone M4 Evidence Report (`0.4.0` — Conservative MDL Formatter)

- **Gate Result**: `PASS` (all local and hosted CI checks green; PR merge, release tag, and Marketplace/npm publication require explicit maintainer approval)
- **Branch**: `m4-conservative-formatter`
- **Base Commit (M3.1)**: `7ca4ceb` (PR #1, merged cleanly into `m4-conservative-formatter`)
- **Code-Bearing Commit**: `ee378cc`
- **Target Version**: `0.4.0`

## Upstream Provenance (`sources.lock.json`)

- `mdl_docs`: `89707367b951ea79bedc71f51ab213886e0f62ce`
- `mit_zork`: `d94501340842e006791fce0757dc0043b8ec8916`
- `mdlzork`: `bdcd4a671b4707f7acad5a2e3aa3cc9f51bf19b3`
- `mdl_racket`: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`
- `mdl_websrv`: `04f6299d1b98a6536e602b0de56d96f48125470c`

## Summary of Delivered Capabilities (including Part A Consolidation)

1. **`@mdl-tools/formatter` (`packages/mdl-formatter`)**:
   - Conservative, non-evaluating formatter built on `@mdl-tools/syntax` (`ADR-0013`).
   - Normalizes leading indentation and trailing line whitespace outside protected spans while preserving comments, strings, character literals (including EOL `!\ `), escapes, OBLIST trailers, CRLF/LF, UTF-8 BOM, and final newlines byte-for-byte.
   - Pre-edit abstention on syntax/incomplete errors, `tooLarge` (enforced pre-parse against `HARD_MAX_FILE_SIZE`), any `READ-TABLE`/`PARSE-TABLE` (`MDL-FMT-READER-CUSTOMIZED`) or `EVALTYPE`/`APPLYTYPE` (`MDL-FMT-EVAL-CUSTOMIZED`) atom or string literal, layout-sensitive `%`/`%%` read-time evaluation (`isReadEvalLayoutSafe`, allowing only leaf literals, `%<>`, and nested `ReadMacro`s), and `mdl-racket` incompatibilities (`MDL-FMT-RACKET-UNSUPPORTED`).
   - Single shared configuration precedence (`resolveEffectiveFormatterConfig`): `defaults < LSP FormattingOptions < mdl.project.json < explicit editor settings < CLI overrides`, clamped to `HARD_MAX_FILE_SIZE` (`8 MiB`), with `indentSize` in `1..8` and `maxFileSize` in `1024..HARD_MAX_FILE_SIZE`.
   - Post-edit validation (`validateFormattedOutput`) enforcing sorted non-overlapping edits, UTF-8 byte cap, zero introduced syntax errors, 1-to-1 non-trivia token equality, byte-exact comment preservation, CST structural equivalence, `toRacketAst` projection equivalence, and idempotence (`secondEdits.length === 0`).
2. **`mdl-fmt` CLI (`packages/mdl-formatter/src/cli.ts`)**:
   - Uses `resolveEffectiveFormatterConfig` for both formatting and I/O size limits (`readStdin` and `readFileBoundedNoFollow`).
3. **LSP, On-Type Indentation & Packaged VSIX Acceptance**:
   - `MdlOnTypeFormattingProvider` (`packages/vscode-mdl/src/indent.ts`) skips `#lang mdl`/BOM line 0, continuation lines after odd trailing backslashes, `Comment` CST spans, and EOF after unterminated string/character literals.
   - `scripts/smoke-vsix.mjs` + `packages/vscode-mdl/test/integration/packaged-vsix-runner.ts` install the candidate `.vsix` into an isolated `--extensions-dir` and verify extension identity/version, bundled assets, commands, LSP diagnostics/hover/completion/navigation/formatting, commenting, escaped-bracket jump, and Restricted Mode on VS Code `1.90.2` and `1.96.4`.
   - `scripts/generate-provenance.mjs` generates `dist/PROVENANCE.json` directly from `sources.lock.json`.

## Verification Commands & Exit Statuses (at `ee378cc`)

| Check | Command | Result |
| --- | --- | --- |
| Build & Bundle | `npm run build` | `PASS` (exit 0, all 8 packages + grammar) |
| Codebase Lint & Typecheck | `npm run lint:codebase` | `PASS` (exit 0, v0.4.0, zero forbidden APIs or raw `any`) |
| Unit, Property, CLI, LSP & Grammar Suites | `MDL_CI_STRICT=1 npm test` | `PASS` (exit 0; 18/18 formatter tests, 108/108 grammar corpus) |
| Differential Conformance (`mdl/parser.rkt`) | `MDL_CI_STRICT=1 npm run test:differential` | `PASS` (exit 0; `0 MISMATCH` across 108 corpus files + 312 manual blocks) |
| Formatter Corpus & Manual Conformance | `MDL_CI_STRICT=1 MDL_FORMATTER_REQUIRE_RACKET=1 node scripts/verify-formatter-corpus.mjs` | `PASS` (exit 0; 108 corpus + 312 manual blocks, 88 AST pairs compared, `0` mismatches, `0` idempotence/validation failures) |
| Performance Benchmarks | `node --expose-gc scripts/bench-m4.mjs` | `PASS` (exit 0; all 5 p95 budgets met, `heapUsed=5.0MiB`) |
| Packaging & Tarball Smoke Tests | `npm run package && node scripts/smoke-lint-pkg.mjs && node scripts/smoke-lsp-pkg.mjs && node scripts/smoke-fmt-pkg.mjs && node scripts/verify-package-contents.mjs && node scripts/test-release-guards.mjs` | `PASS` (exit 0) |
| Packaged VSIX Runtime & Restricted Mode (`1.90.2` + `1.96.4`) | `node scripts/smoke-vsix.mjs && VSCODE_TEST_VERSION=1.96.4 node scripts/smoke-vsix.mjs` | `PASS` (exit 0 on both `1.90.2` and `1.96.4`) |
| VS Code Integration (`1.90.2` + Restricted Mode) | `npm run test:integration` | `PASS` (exit 0; 7/7 + Restricted Mode) |

## `0.4.0` Release Artifacts (`dist/SHA256SUMS`)

```text
68140b29d2a865403b49893206029bfd88199f5578cc74d0bbf99b193e711b68  mdl-language-0.4.0.vsix
37a5b08d07ec7ab77d37fc117af7c2a38d060f3f772e3714c5c255bf18f6d90e  mdl-tools-lint-0.4.0.tgz
7e401cf30ac64bba6da75c5cd5646a3200579537e39e838fd3c6730a3305d181  mdl-tools-language-server-0.4.0.tgz
75ec2be6b62a7bc1b6149e931ebf8c6cec8bf3e6410169be9c7d26eb60597cb4  mdl-tools-formatter-0.4.0.tgz
```

## Hosted CI Verification (PR #2)

- **PR #2**: <https://github.com/quaat/mdl-vscode/pull/2> (`m4-conservative-formatter` -> `m3.1-production-stabilization`)
- **Initial M4 Acceptance (`ee378cc` / `4d000ad`)**:
  - CI: <https://github.com/quaat/mdl-vscode/actions/runs/47318839140>
  - Differential Conformance: <https://github.com/quaat/mdl-vscode/actions/runs/47318838951>
  - MDL Lint Example: <https://github.com/quaat/mdl-vscode/actions/runs/47318839454>
- **macOS Adversarial Benchmark Investigation (`47355223238/job/145117820861`)**:
  - Failure observed: `nestedOpenIncompatibleClose: 80k=12.7015ms, 320k=211.855917ms, ratio=16.68`.
  - Root cause: `parse()` is strictly O(n) (`hasCompatibleOpen` short-circuits in O(1), `stackScans === 0`, `tokensProcessed` 320k/80k = `4.00`, `framesPopped` 320k/80k = `4.00`), verified via deterministic `ParseMetrics` instrumentation in `packages/mdl-syntax/src/parser.ts` and `--expose-gc` comparative runs (`noGc` up to `105.8ms` vs `withGc` `58.3-78.2ms`). Retaining 640k CST nodes across un-GC'd iterations triggered a V8 major GC pause inside the 320k timed window.
  - Fix: Added deterministic `ParseMetrics` operation-count assertions (`tokensProcessed`, `framesPopped`, `stackScans === 0`) and `--expose-gc` isolation between iterations in `scripts/run-adversarial.mjs` and `packages/mdl-syntax/test/adversarial-scaling.test.ts` while retaining the `timings[320_000] > 80 && ratio > 10` timing gate.

## Sub-Reports

- [Formatter Conformance Report](FORMATTER-CONFORMANCE.md)
- [Performance Report](PERFORMANCE.md)
- [Independent Adversarial Review](INDEPENDENT-REVIEW.md)
