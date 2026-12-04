# Milestone M4 Evidence Report (`0.4.0` — Conservative MDL Formatter)

- **Gate Result**: `PASS`
- **Branch**: `m4-conservative-formatter`
- **Base Commit (M3.1)**: `11460df` (PR #1)
- **Verified Implementation Commit**: `c8fcf52`
- **Target Version**: `0.4.0`

## Upstream Provenance (`sources.lock.json`)

- `mdl_docs`: `89707367b951ea79bedc71f51ab213886e0f62ce`
- `mit_zork`: `d94501340842e006791fce0757dc0043b8ec8916`
- `mdlzork`: `bdcd4a671b4707f7acad5a2e3aa3cc9f51bf19b3`
- `mdl_racket`: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`
- `mdl_websrv`: `04f6299d1b98a6536e602b0de56d96f48125470c`

## Summary of Delivered Capabilities

1. **`@mdl-tools/formatter` (`packages/mdl-formatter`)**:
   - Conservative, non-evaluating formatter built on `@mdl-tools/syntax` (`ADR-0013`).
   - Normalizes leading indentation (`DEFINE`, `DEFMAC`, `FUNCTION`, `PROG`, `REPEAT`, `BIND`, `UNWIND`, `COND`, `LIST`, `VECTOR`, `UVECTOR`, `FORM`, `SEGMENT`, `TEMPLATE`) and trailing line whitespace outside protected spans while preserving comments, strings, character literals (including EOL `!\ `), escapes, OBLIST trailers, CRLF/LF, UTF-8 BOM, and final newlines byte-for-byte.
   - Pre-edit abstention on syntax/incomplete errors, `tooLarge` (enforced pre-parse against `HARD_MAX_FILE_SIZE`), `READ-TABLE`/`PARSE-TABLE` customization (including `BIND`/`PROG`/`REPEAT` binding lists), layout-sensitive read-time evaluation (`%`/`%%` calling I/O/reader functions, `Typed`, `Segment`, or non-allowlisted forms), and `mdl-racket` incompatibilities (`MDL-FMT-RACKET-UNSUPPORTED`).
   - Post-edit validation (`validateFormattedOutput`) enforcing sorted non-overlapping edits, UTF-8 byte cap, zero introduced syntax errors, 1-to-1 non-trivia token equality, byte-exact comment preservation, CST structural equivalence, `toRacketAst` projection equivalence, and idempotence (`secondEdits.length === 0`).
   - `O(N log N)` monotonic CST cursor (`containers` + `comments` stacks) and `WeakMap` `nonTriviaChildren` caching.
2. **`mdl-fmt` CLI (`packages/mdl-formatter/src/cli.ts`)**:
   - Supports `--check`, `--write` (atomic write with `O_NOFOLLOW`/`O_NONBLOCK`, bounded `fstatSync` read, `fchmodSync`, pre-rename `(dev, ino, size, mtimeMs)` identity verification), `--diff`, `--stdin`, `--indent-size`, `--use-tabs`/`--no-tabs`, `--max-file-size`, `--project`/`--no-project` (`mdl.project.json` discovery, project-relative globs, limits, and profile), `--strict`, `-q`/`--quiet`, `-V`/`--version`, `-h`/`--help`.
3. **LSP & VS Code Integration**:
   - Optional `format: { indentSize, useTabs }` in `MdlProjectConfig` and `schemas/mdl.project.schema.json`.
   - `textDocument/formatting` and `textDocument/rangeFormatting` in `@mdl-tools/language-server` (`resolveFormatOptions` with longest-root matching and `projectConfig.format < mdl.format.* < LSP options` precedence).
   - `mdl.format.indentSize` (default `2`) and `mdl.format.useTabs` (default `false`) in `packages/vscode-mdl/package.json` and `readExplicitMdlSettings` middleware (no default `editor.formatOnSave`).

## Verification Commands & Exit Statuses

| Check | Command | Result |
| --- | --- | --- |
| Build & Bundle | `npm run build` | `PASS` (exit 0, all 8 packages + grammar) |
| Codebase Lint & Typecheck | `npm run lint:codebase` | `PASS` (exit 0, v0.4.0, zero forbidden APIs or raw `any`) |
| Unit, Property, CLI, LSP & Grammar Suites | `MDL_CI_STRICT=1 npm test` | `PASS` (exit 0; 16/16 formatter tests, 108/108 grammar corpus) |
| Differential Conformance (`mdl/parser.rkt`) | `MDL_CI_STRICT=1 npm run test:differential` | `PASS` (exit 0; `0 MISMATCH` across 108 corpus files + 312 manual blocks) |
| Formatter Corpus Conformance & AST Equivalence | `MDL_CI_STRICT=1 MDL_FORMATTER_REQUIRE_RACKET=1 node scripts/verify-formatter-corpus.mjs` | `PASS` (exit 0; 108 files, 91.7% coverage, 68 AST pairs compared, `0` mismatches) |
| Performance Benchmarks | `node --expose-gc scripts/bench-m4.mjs` | `PASS` (exit 0; all 5 p95 budgets met, `heapUsed=5.0MiB`) |
| Packaging & Tarball/VSIX Smoke Tests | `npm run package && node scripts/smoke-lint-pkg.mjs && node scripts/smoke-lsp-pkg.mjs && node scripts/smoke-fmt-pkg.mjs && node scripts/verify-package-contents.mjs && node scripts/test-release-guards.mjs && node scripts/smoke-vsix.mjs` | `PASS` (exit 0) |
| VS Code Integration (`1.90.2` & `1.96.4` + Restricted Mode) | `npm run test:integration` and `VSCODE_TEST_VERSION=1.96.4 npm run test:integration` | `PASS` (exit 0; 7/7 + Restricted Mode on both versions) |

## `0.4.0` Release Artifacts (`dist/SHA256SUMS`)

```text
c905c3cb98f49629c020d683a5720b6b4e7ac0ac0ded38c65dbb48424a188e02  mdl-language-0.4.0.vsix
37a5b08d07ec7ab77d37fc117af7c2a38d060f3f772e3714c5c255bf18f6d90e  mdl-tools-lint-0.4.0.tgz
6b635de1b75651cebe21eb83b1bc59f90ca3e1cc11532c9cc45740578d6eb5f9  mdl-tools-language-server-0.4.0.tgz
ba6ff912392c2fc327b31bd33190116594ce292eabbec6b5bf8311ba9e090e2f  mdl-tools-formatter-0.4.0.tgz
```

## Hosted CI Verification (PR #2, commit `31b4cec`)

- **PR #2**: <https://github.com/quaat/mdl-vscode/pull/2> (`m4-conservative-formatter` -> `m3.1-production-stabilization`)
- **CI (Ubuntu 24.04 Node 20/22, Windows Server 2022 Node 22, macOS 15 Node 22)**: `PASS` — <https://github.com/quaat/mdl-vscode/actions/runs/47311504526>
- **Differential Conformance (Racket `8.10-bc`, `MDL_CI_STRICT=1`, `MDL_FORMATTER_REQUIRE_RACKET=1`)**: `PASS` — <https://github.com/quaat/mdl-vscode/actions/runs/47311504655>
- **MDL Lint Example**: `PASS` — <https://github.com/quaat/mdl-vscode/actions/runs/47311504460>

## Sub-Reports

- [Formatter Conformance Report](FORMATTER-CONFORMANCE.md)
- [Performance Report](PERFORMANCE.md)
- [Independent Adversarial Review](INDEPENDENT-REVIEW.md)
