# M4 Formatter Conformance Evidence

- **Script**: `scripts/verify-formatter-corpus.mjs`
- **Command**: `MDL_CI_STRICT=1 MDL_FORMATTER_REQUIRE_RACKET=1 node scripts/verify-formatter-corpus.mjs`
- **Code-Bearing Commit**: `ee378cc`
- **Oracle**: Pinned `mdl_racket` (`f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`) via `conformance/racket/dump-ast.rkt`

## Corpus Results (108 Pinned Files)

| Metric | Value | Gate Requirement | Status |
| --- | --- | --- | --- |
| Total corpus files | 108 | — | — |
| Formatted | 57 | — | — |
| Unchanged | 29 | — | — |
| Intentionally abstained (syntax/reader-table/evaltype/unsafe read-eval) | 22 | — | — |
| Unsupported by runtime reader (`dump-ast.rkt` unreadable on both sides) | 2 | — | — |
| Validation failures (`validation-failed`) | **0** | `0` | `PASS` |
| Idempotence failures (`r2.status !== "unchanged"`) | **0** | `0` | `PASS` |
| Racket `dump-ast.rkt` AST pairs compared (`stripSpans(a.nodes)` vs `stripSpans(b.nodes)`) | 55 | `> 0` | `PASS` |
| Racket AST mismatches | **0** | `0` | `PASS` |

## Manual Reader-Valid Blocks (`312` Blocks from Pinned `mdl_docs`)

| Metric | Value | Gate Requirement | Status |
| --- | --- | --- | --- |
| Total reader-valid manual blocks | 312 | — | — |
| Formatted | 35 | — | — |
| Unchanged | 273 | — | — |
| Intentionally abstained (syntax/reader-table/evaltype/unsafe read-eval) | 4 | — | — |
| Unsupported by runtime reader (`dump-ast.rkt` unreadable on both sides) | 2 | — | — |
| Validation failures (`validation-failed`) | **0** | `0` | `PASS` |
| Idempotence failures (`r2.status !== "unchanged"`) | **0** | `0` | `PASS` |
| Racket `dump-ast.rkt` AST pairs compared | 33 | `> 0` | `PASS` |
| Racket AST mismatches | **0** | `0` | `PASS` |

Note: Hardening `isReadEvalLayoutSafe` to abstain on all non-empty `Form`s inside `%`/`%%` `ReadMacro`s and any static `READ-TABLE`/`PARSE-TABLE`/`EVALTYPE`/`APPLYTYPE` atom increased conservative abstentions on historical Zork files (from 9 to 22) in exchange for strict layout-safety guarantees (`0` validation failures, `0` AST mismatches, `0` idempotence failures).

## Preserved MDL Invariants

1. **EOL character literals (`!\ `)**: Trailing-whitespace trimming checks `isOffsetInWhitespaceToken(doc, offset)` so `!\ ` and `FOO\ ` at EOL are never stripped.
2. **Escaped line breaks (`A\\\n  \uFEFFB\n`)**: Continuation lines preceded by an odd number of backslashes are left untouched so adjacent atoms cannot merge.
3. **Leading UTF-8 BOM (`\uFEFF`)**: Preserved byte-for-byte in CLI (`ignoreBOM: true`) and core (`line === 0 && text.startsWith("\uFEFF")` preserves leading spacing because `U+FEFF` is not whitespace in `mdl/parser.rkt`).
4. **Reader & evaluator customization (`READ-TABLE`, `PARSE-TABLE`, `EVALTYPE`, `APPLYTYPE`)**: Abstains on any static atom reference anywhere in the document (`MDL-FMT-READER-CUSTOMIZED`, `MDL-FMT-EVAL-CUSTOMIZED`), and abstains on `%`/`%%` (`ReadMacro`) unless the operand is provably layout-independent (`%<>`, leaf literal, or `GVal`/`LVal`/`Quote`/`ReadMacro` chain over leaf literals).
5. **Property-based testing**: `fast-check` (100 runs) verifies non-trivia token preservation, CST structural equivalence, and idempotence on randomly generated valid MDL forms.
