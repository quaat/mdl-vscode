# ADR-0013: Conservative MDL Formatter (`@mdl-tools/formatter`)

## Status
Accepted (M4 — `0.4.0`)

## Context
MDL has reader-sensitive syntax (`%` and `%%` read-time evaluation, mutable `READ-TABLE` / `PARSE-TABLE`, object comments `;obj` rather than end-of-line comments, multiline strings, character literals `!\c` / `!"c`, OBLIST-qualified atoms `PNAME!-OBLIST`, segment delimiters `!< ... !>`, and `#DECL` / `#TYPE` prefixes). An aggressive pretty-printer or regex-based reformatter would corrupt code or alter semantics.

## Decision

1. **Single Parser, Zero Evaluation**: `@mdl-tools/formatter` depends directly on `@mdl-tools/syntax` (`parse`, `LineIndex`, `toRacketAst`). It never introduces an independent parser and never evaluates MDL source code.
2. **Minimal Non-Overlapping Whitespace Edits**:
   - The layout engine computes line-start indentation and trailing-whitespace cleanup ONLY on lines whose leading offset is outside `string`, `character`, `atom`, and multiline `Comment` interiors.
   - It never inserts or removes newlines, never reflows tokens, never modifies `#lang mdl`, BOM (`\uFEFF`), line-ending style (`\r\n` vs `\n`), or final newline state.
   - All non-trivia tokens and all `Comment` CST nodes are preserved byte-for-byte.
3. **Historical MDL Indentation Rules**:
   - Top-level forms start at column `0`.
   - Binding/body forms (`DEFINE`, `DEFMAC`, `FUNCTION`, `PROG`, `REPEAT`, `BIND`, `UNWIND`) indent body lines to `openCol + indentSize`.
   - `COND` clauses indent to `openCol + indentSize` (or align with the first clause if on the opening line).
   - General containers (`Form`, `List`, `Vector`, `UVector`, `Template`, `Segment`) align continuation lines to `openCol + openText.length` (or `openCol + indentSize` if the first child starts on a following line).
   - Closing-only lines align with their container's opening column.
4. **Abstention & Safety Validation**:
   - Abstains with structured status (`abstained`) on `tooLarge`, any syntax error (`MDL-SYN-001..005`, `MDL-SYN-008`, unclosed/incomplete containers), any static reference to `READ-TABLE` or `PARSE-TABLE` (`MDL-FMT-READER-CUSTOMIZED`), any static reference to `EVALTYPE` or `APPLYTYPE` (`MDL-FMT-EVAL-CUSTOMIZED`), or any `%` / `%%` read-time evaluation outside safe leaf-literal / `%<>` forms (`MDL-FMT-READ-EVAL`, via `isReadEvalLayoutSafe`).
   - **Reader-Environment Assumptions**: Static formatting assumes the standard default MDL reader environment (`READ-TABLE`, `PARSE-TABLE`, `EVALTYPE`, `APPLYTYPE` unmodified, and no external file/macro side effects altering reader dispatch). Any file referencing `READ-TABLE`/`PARSE-TABLE`/`EVALTYPE`/`APPLYTYPE` or containing non-trivial `%`/`%%` read-macro forms abstains with zero edits.
   - Every proposed edit set is validated before returning (`validate.ts`): sorted non-overlapping edits, zero syntax errors on re-parse, 1-to-1 non-trivia token equality, 1-to-1 byte-for-byte `Comment` equality, iterative CST structural equality, `toRacketAst` projection equivalence, and 2nd-pass idempotence. If validation fails, returns `validation-failed` with zero edits.
   - Note: AST equivalence does not prove semantic equivalence under arbitrary runtime-customized read tables; files with safe `%`/`%%` forms still report `hasReadTimeEvaluation: true`.
5. **Configuration Precedence, CLI & LSP Integration**:
   - **Single Shared Precedence (`resolveEffectiveFormatterConfig`)**: `defaults < LSP FormattingOptions < mdl.project.json formatting < explicit editor settings < CLI overrides`, clamped to `HARD_MAX_FILE_SIZE` (`1 MiB`). Both `mdl-fmt` CLI and `mdl-language-server` call `resolveEffectiveFormatterConfig`.
   - `mdl-fmt` CLI reuses `@mdl-tools/workspace` (`validateProjectConfig`, `compileGlob`, `readBoundedRegularFile`, `hasSymlinkParent`) for consistent project discovery and filesystem security.
   - `mdl-language-server` exposes `textDocument/formatting` and `textDocument/rangeFormatting` (`documentFormattingProvider`, `documentRangeFormattingProvider`). `editor.formatOnSave` is NOT enabled by default.
   - `MdlOnTypeFormattingProvider` (`packages/vscode-mdl/src/indent.ts`) remains client-side for synchronous newline indentation in Restricted/virtual contexts, using the same container-alignment semantics while skipping `#lang mdl`/BOM line 0, lines following odd trailing backslashes, and `Comment` CST spans.
6. **Minimum Corpus Formatting Target**:
   - `0` validation failures, `0` AST mismatches, and `100%` idempotence across all pinned corpus files and reader-valid manual blocks (`astCompared > 0`), with explicit disposition accounting (`formatted`, `unchanged`, `intentionallyAbstained`, `unsupportedByRuntimeReader`). Safety abstentions take precedence over coverage percentage targets.
