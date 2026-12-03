# Changelog

## 0.3.0 (2026-12-03) — M2.1 Semantic Stabilization & M3 Language Server

### M2.1 — Semantic Stabilization
- **Case-sensitive semantic resolution**: Removed automatic `.toUpperCase()` normalization from `@mdl-tools/registry` (`getSubroutine`/`getType`) and `@mdl-tools/analysis` special-form dispatch, `READ-TABLE`/`PARSE-TABLE`, and `#DECL` checks. Added separate `findSubroutinesCaseInsensitive`/`findTypesCaseInsensitive` helpers for documentation search.
- **Conservative arity & applicability**: Downgraded `MDL-SEM-004` and `MDL-SEM-005` to `warning` (`certainty: "likely"`), suppressing `MDL-SEM-004` on rebound names, unverified arity, `SEGMENT` splices, or `readerUncertain`, and suppressing `MDL-SEM-005` when `APPLYTYPE`/`EVALTYPE` customization is present.
- **Explicit evaluation contexts**: Replaced `quoted: boolean` with `EvalContext` (`evaluated`, `quoted-data`, `param-spec`, `decl-syntax`, `function-body`, `fsubr-arg`, `macro-body`, `read-time`, `unknown`) and exported `DocumentIndex`.
- **Registry v2**: Audited Appendix 2 `FSUBR` classification (`STACKFORM` is `FSUBR`; `GO` and `MANIFEST` are `SUBR`s), added `metadataVerification` & `arityVerification`, and curated descriptions + parseable examples for 50 core primitives.
- **Prototype-safe keys & strict `@mdl-tools/lint` contract**: Used `Map`/`hasOwnProperty` for all source-derived keys (`constructor`, `toString`, `__proto__`, `hasOwnProperty`), added `KNOWN_RULE_IDS` validation, implemented `--strict`, `--max-file-size`, `--quiet`, `--allow-empty`, `--max-files`, `--max-total-bytes`, `--max-diagnostics`, fatal UTF-8 decoding, `package.json`-sourced `--version`, and SARIF `tool.driver.rules`.

### M3 — Workspace Intelligence & Language Server (`@mdl-tools/workspace`, `@mdl-tools/language-server`)
- **`@mdl-tools/workspace`**: Multi-root workspace index, validated `mdl.project.json` schema (`defaults < mdl.project.json < editor < CLI`), incremental per-document invalidation, binding-candidate definition/reference resolution, and static `FLOAD` dependency resolver with canonical symlink/junction containment checks.
- **`@mdl-tools/language-server`**: Standalone stdio LSP server (`utf-16` positions, `hover`, `completion` with prefix-preserving `textEdit`, `signatureHelp`, `documentSymbol`, `workspace/symbol`, `definition`, `references`, `documentHighlight`, `semanticTokens/full`, `publishDiagnostics` with stale-version suppression).
- **`quaat.mdl-language` VS Code extension**: Migrated semantic providers to `vscode-languageclient` launching only the bundled `dist/server.js`, retaining client-side TextMate highlighting, folding, indentation, commenting, and manual lookup with Restricted Mode support.

## 0.2.0 (2026-12-03) — M1.1 Stabilization & M2 Shared Language Intelligence
- Added `@mdl-tools/registry`, `@mdl-tools/analysis`, `@mdl-tools/lint`, and VS Code hover/completion/signature help/diagnostics.

## 0.1.0 (2026-12-03) — M1 Basic VS Code Extension
- Added `@mdl-tools/syntax`, generated TextMate grammar, folding, indentation, object commenting, `#lang mdl` detection, and manual lookup.
