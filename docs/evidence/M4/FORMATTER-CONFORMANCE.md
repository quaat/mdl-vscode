# M4 Formatter Conformance Evidence

- **Script**: `scripts/verify-formatter-corpus.mjs`
- **Command**: `MDL_CI_STRICT=1 MDL_FORMATTER_REQUIRE_RACKET=1 node scripts/verify-formatter-corpus.mjs`
- **Oracle**: Pinned `mdl_racket` (`f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`) via `conformance/racket/dump-ast.rkt`

## Corpus Results (108 Pinned Files)

| Metric | Value | Gate Requirement | Status |
| --- | --- | --- | --- |
| Total corpus files | 108 | — | — |
| Formatted | 70 | — | — |
| Unchanged | 29 | — | — |
| Abstained (syntax/reader-table/unsafe read-eval) | 9 | — | — |
| Coverage (`formatted + unchanged`) | **91.7%** (99/108) | `>= 90%` | `PASS` |
| Validation failures (`validation-failed`) | **0** | `0` | `PASS` |
| Idempotence failures (`r2.status !== "unchanged"`) | **0** | `0` | `PASS` |
| Racket `dump-ast.rkt` AST pairs compared (`stripSpans(a.nodes)` vs `stripSpans(b.nodes)`) | 68 | — | — |
| Racket AST skipped (unreadable on both sides) | 2 | — | — |
| Racket AST mismatches | **0** | `0` | `PASS` |

## Preserved MDL Invariants

1. **EOL character literals (`!\ `)**: Trailing-whitespace trimming checks `isOffsetInWhitespaceToken(doc, offset)` so `!\ ` and `FOO\ ` at EOL are never stripped.
2. **Escaped line breaks (`A\\\n  \uFEFFB\n`)**: Continuation lines preceded by an odd number of backslashes are left untouched so adjacent atoms cannot merge.
3. **Leading UTF-8 BOM (`\uFEFF`)**: Preserved byte-for-byte in CLI (`ignoreBOM: true`) and core (`line === 0 && text.startsWith("\uFEFF")` preserves leading spacing because `U+FEFF` is not whitespace in `mdl/parser.rkt`).
4. **Reader customization & read-time evaluation**: Abstains on `SET`/`SETG`/`BIND`/`PROG`/`REPEAT`/`PUT` targeting `READ-TABLE`/`PARSE-TABLE`, and abstains on `%`/`%%` (`ReadMacro`) unless the operand is provably layout-independent (leaf literal, `%<>`, or `GVal`/`LVal`/`Quote`/unqualified allowlisted `Form` free of `Typed`, `Segment`, or reader/I/O atoms).
5. **Property-based testing**: `fast-check` (100 runs) verifies non-trivia token preservation, CST structural equivalence, and idempotence on randomly generated valid MDL forms.
