# Proposal MDL-RACKET-0001: Shared Lexical Conformance & Reader Alignment

**Target Repository**: `quaat/mdl-racket`
**Submitted Issue**: https://github.com/quaat/mdl-racket/issues/237

## Context

`mdl-vscode` maintains a lossless, error-tolerant, non-evaluating parser in
TypeScript (`packages/mdl-syntax`), while `mdl-racket` maintains the strict,
fail-closed Racket reader (`mdl/parser.rkt`) and compiler classification rules
(`mdl/compiler.rkt`). Differential testing across 108 historical/modern MDL
files (`mit_zork`, `mdlzork`, `mdl_racket`, `mdl_websrv`) and 312 manual
`reader-valid` code blocks currently achieves 0 undocumented mismatches.

To keep reader alignment durable without coupling implementations or requiring
identical regular expressions between TypeScript and Racket, we propose four
prioritized steps:

## Priorities

1. **Focused historical reader probes for `OQ-01` through `OQ-04`** (highest priority):
   Run pinned Confusion probes in `mdl-racket` to settle:
   - `OQ-01`: `#` and `%` inside `ATOM` `PNAME`s (`A#B`, `A%B`).
   - `OQ-02`: Leading `+` signs and exponents > 2 digits (`+5`, `1E100`, `1.0E+100`).
   - `OQ-03`: `!>` / `!]` mismatches (`<A !>`, `[A !]`) in Confusion `READ`.
   - `OQ-04`: Trailing `^C` / `ESC` bytes in historical ITS source files (`mit_zork/zork/*`).
2. **Shared machine-readable lexical conformance corpus**:
   Maintain a shared JSON/MDL fixture suite explicitly covering:
   - Escaped `ATOM` names (`\` quoting, `A\!-B`, `DEAD\!!-WORDS`, `.\5`).
   - `OBLIST` trailers (`A!-OB`, recursive `B!-A!-OB`, ROOT `TOPLEVEL!-`).
   - Numeric classification (`FIX`, `N.`, `*N*`, `FLOAT`, `.5` vs `.5A`).
   - Reader prefixes (`'`, `,`, `.`, `..`, `!`, `!\`, `!"`, `![`, `!<`, `%`, `%%`, `;`, `#DECL`, `#FALSE`, `#type`).
3. **Stable, non-evaluating Racket AST inspection interface**:
   Expose `mdl/parser.rkt`'s `parse-mdl` output (node kinds, values, 1-based
   line/column) as a stable CLI/library JSON dump so downstream tools do not
   need to maintain a separate wrapper.
4. **Declarative lexical specification**:
   Publish a declarative JSON summary of verified delimiters, digraphs (`!]` /
   `!>`), and prefix rules, without requiring identical regex engines or
   syntax between Racket and TypeScript.

## Non-goals

- Do not weaken `mdl/parser.rkt`'s fail-closed runtime semantics.
- Do not add Node.js dependencies to `mdl-racket`.
