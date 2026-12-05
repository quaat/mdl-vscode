# M4 Independent Adversarial Review Record

- **Reviewers**:
  - OpenAI Codex CLI (`codex exec --sandbox read-only`, `gpt-6.2-sol`)
  - Independent Read-Only Review Subagent (`M4 Part A Independent Reviewer`)
- **Final Result**: **0 Critical**, **0 High** findings remaining at code-bearing commit `ee378cc`.

## Review Rounds & Dispositions

### Round 1 (Baseline `2e88064`, diff `11460df..2e88064`)
- **Result**: 0 Critical, 7 High, 8 Medium, 3 Low.
- **Dispositions (fixed in `f01ff07`)**:
  - **High #1** (`A\\\n  \uFEFFB\n` atom merge): Protected `"atom"` spans and continuation lines preceded by an odd number of backslashes (`endsWithOddBackslashes`).
  - **High #2** (`%<READCHR ...>` & `<BIND ((READ-TABLE ...)) ...>`): Added `BIND`/`PROG`/`REPEAT` binding-list inspection and `ReadMacro` layout-safety validation (`MDL-FMT-READ-EVAL`).
  - **High #3** (Quadratic `nonTriviaChildren` & late output cap): Added per-run `WeakMap` caching for `nonTriviaChildren` and pre-allocation `maxOutputBytes` abort check.
  - **High #4** (CLI TOCTOU & `fchmodSync`): Added `readFileBoundedNoFollow` (`O_NOFOLLOW` + `fstatSync`) and `writeFileAtomic` identity check (`dev/ino/size/mtimeMs`) + `fchmodSync`.
  - **High #5 & Low #3** (`verify-formatter-corpus.mjs`): Fixed `a.nodes`/`b.nodes` comparison with `stripSpans`, required `r2.status === "unchanged"`, and moved exit handling outside `try`.
  - **High #6** (`ci.yml` vs Racket): Gated strict Racket AST requirement on `MDL_FORMATTER_REQUIRE_RACKET=1` in `conformance.yml` and `release.yml`.
  - **High #7** (`release.yml` asset list): Added `dist/mdl-tools-formatter-${VER}.tgz` to `gh release create`.
  - **Medium #1, #2, #3, #4, #5, #6, #8 & Low #2**: Added `ignoreBOM: true`, `mdl-racket` profile abstention, longest-root + `projectConfig.format` lookup in LSP/WorkspaceIndex, `projectDir`-relative globs and `--strict` on skipped/capped files in CLI, clean standalone tarball without broken `.d.ts` imports, and aligned CLI limits/docs.

### Round 2 (Commit `232bf22`, diff `f01ff07..232bf22`)
- **Fixes applied**: Leading `\uFEFF` preservation on line 0 (`format.ts`), nested `Form` inspection in `ReadMacro`, monotonic `enclosingContainerCursor`, `O_NONBLOCK` + pre-rename identity check in `cli.ts`, UTF-8 byte cap in `format.ts`/`validate.ts`, and `mdl.format.*` forwarding in `extension.ts`.
- **Remaining identified by Codex**: 0 Critical, 2 High (`%<LIST <LIST!-MY-OBLIST>>` / `%#FORM` & backward quote/comment scan), 1 Medium (`maxFileSize > HARD_MAX_FILE_SIZE`).

### Round 3 (Commits `712b011` & `77568a6`)
- **Fixes applied**: Rejected qualified heads and `Typed` inside `ReadMacro` (`%#FORM (TAKE-CHAR)`), replaced stack scans with `O(1)` `containers` and `comments` arrays on `MonotonicCstCursor`, and enforced `HARD_MAX_FILE_SIZE` clamp in `validateFormatterConfig` + pre-parse UTF-8 byte check in `runFormat`.
- **Remaining identified by Codex**: 0 Critical, 1 High (`%,<TAKE-CHAR #WORD 1>` via `GVal`/`LVal`/`Quote` early return).

### Round 4 (Commits `e4b3376` & `c8fcf52`)
- **Fixes applied**: Walked `GVal`/`LVal`/`Quote` descendants in `isReadEvalLayoutSafe` (`e4b3376`), and stopped `subStack` at nested `ReadMacro` nodes (`c8fcf52`) so `checkAbstention` handles each `ReadMacro` in `O(N)` linear time.

### Round 5 — Part A Consolidation Review (Commit `e8154b2`, diff `c8fcf52..e8154b2`)
- **Codex CLI Findings**: 0 Critical, 2 High, 4 Medium, 2 Low.
- **Independent Review Subagent Findings**: 0 Critical, 1 High, 1 Medium, 5 Low.
- **Dispositions (fixed in `ee378cc`)**:
  - **High #1 (Codex)** (`%'`/`%,`/`%.` rebound `QUOTE`/`GVAL`/`LVAL` in `isReadEvalLayoutSafe`): Restricted `isReadEvalLayoutSafe` in `packages/mdl-formatter/src/format.ts` to allow only leaf literals (`Atom`/`Number`/`String`/`Character`), `%<>` (empty `Form`), and nested `ReadMacro` nodes; `GVal`/`LVal`/`Quote` inside `ReadMacro` now abstain (`MDL-FMT-READ-EVAL`).
  - **High #2 (Codex)** (`<SET <LOOKUP "READ-TABLE" <ROOT>> .MY-TABLE>` indirect customization): Added `String` node check in `checkAbstention` (`format.ts`) for `"READ-TABLE"`, `"PARSE-TABLE"`, `"EVALTYPE"`, and `"APPLYTYPE"`, and removed the unreachable `Form`-head `READ-TABLE`/`PARSE-TABLE` special-case block.
  - **High #3 (Subagent) / Medium #1 (Codex)** (`cli.ts` `maxFileSize` precedence & I/O cap mismatch): Tracked `maxFileSizeOverride` in `packages/mdl-formatter/src/cli.ts` and used `effectiveMaxFileSize` from `resolveEffectiveFormatterConfig` for both `readStdin` and `readFileBoundedNoFollow`.
  - **Medium #2 (Codex + Subagent)** (`indentSize` upper bound & `< 1024` `projectConfig.limits.maxFileSize`): Aligned `indentSize` upper bound to `1..8` in `packages/mdl-formatter/src/config.ts` and clamped `projectConfig.limits.maxFileSize` to `[1024, HARD_MAX_FILE_SIZE]` in `resolveEffectiveFormatterConfig`.
  - **Medium #3 (Codex)** (`indent.ts` EOF after unterminated string `<LIST "text\n`): Added `lineStartOffset === tok.end && tok.unterminated && (tok.kind === "string" || tok.kind === "character")` guard in `packages/vscode-mdl/src/indent.ts`. (Pre-existing `!"a` lexer rule noted as out-of-scope for M4 Part A.)
  - **Low #1 (Codex)** (`packaged-vsix-runner.ts` formatting assertion): Asserted exact `range` (`line 1, char 0`) and `newText === "  "`.
  - **Low #6 (Subagent)** (`smoke-vsix.mjs` entry check): Switched `listOut.includes(req)` to exact line-set membership `vsixEntries.has(req)`.
