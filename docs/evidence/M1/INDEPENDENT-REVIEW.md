# Independent Subagent Review — M1 (Phase 1)

**Review type**: Independent read-only `research` subagent review (conversation
`360a3867-0a77-4a86-a925-3434e436a210`). This is an automated subagent review,
not a human maintainer review.

## Scope Reviewed

- `packages/mdl-syntax/src/{spec,lexer,parser,project-racket}.ts`
- `packages/vscode-mdl/syntaxes/mdl.tmLanguage.src.json` and `scripts/build-grammar.mjs`
- `docs/CONFORMANCE.md`, `conformance/divergences.json`, `docs/SYNTAX-TRACEABILITY.md`
- Cross-checked against pinned `.cache/corpora/mdl_docs/docs/` and `.cache/corpora/mdl_racket/mdl/{parser,compiler}.rkt`

## Findings and Dispositions

| # | Severity | Summary | Disposition |
| --- | --- | --- | --- |
| 1 | High | `toRacketAst` silently diverged on `. X`, `.(X)`, and `..5` (`LVal` edge cases) | **FIXED**: `LVal` projection now rejects whitespace/compound payloads with `empty local reference` and records `D-03` for `..5`. Regression tests added in `parser.test.ts`. |
| 2 | High | `toRacketAst` silently diverged on `,123` and `, FOO` (`GVal` with number or whitespace) | **FIXED**: `GVal` projection emits string for unspaced `Number` and nested `RacketAstNode` when trivia/comment precedes payload. Regression tests added in `parser.test.ts`. |
| 3 | High | `toRacketAst` diverged on `#WORD .5` and `#DECL FOO` | **FIXED**: `startsTypedPayloadChar` excludes leading `.` on `Number`; `#DECL` without `List` payload returns projection error. Regression tests added in `parser.test.ts`. |
| 4 | Medium | `#lang mdl` regex matched across newlines (`#lang\nmdl`) | **FIXED**: Restricted to `[ \t]+` and `(?=$|[ \t\r\n])` in `lexer.ts` and `\\A#lang[ \\t]+\\S+` in `mdl.tmLanguage.src.json`. Regression test added in `lexer.test.ts`. |
| 5 | Medium | Bare `#` (e.g., `(#)`) emitted `MDL-SYN-004` error instead of `atom("#")` | **FIXED**: `lexer.ts` emits `atom` (`pname: "#"`) when `processed === ""` and `!escaped`. Regression test added in `lexer.test.ts`. |
| 6 | Medium | `toRacketAst` used JS call-stack recursion (stack overflow on ~5,000+ nested `(`) | **FIXED**: Rewrote `toRacketAst` using an explicit work stack. Regression test with 6,000 nested `(` added in `parser.test.ts`. |
| 7 | Medium | TextMate `form-head` scoped `<1 .X>` as `entity.name.function.call.mdl` instead of number | **FIXED**: Included `#number` inside `#form-head` before generic call rule. Regression assertion added in `core.mdl`. |
| 8 | Low | TextMate `argument-modifier` scopes `"AUX"`, `"VALUE"`, etc. globally | **DEFERRED (Phase 2)**: Inherent limitation of context-free TextMate lists; semantic/LSP tokens in Phase 3 will distinguish parameter lists from data. |
| 9 | Low | TextMate `;` at EOL before next-line object; greedy `!-` capture in `B!-A!-OB` | **PARTIAL FIX**: Fixed `!-` capture in `mdl.tmLanguage.src.json` so all `!-` separators in recursive trailers are scoped (`core.mdl` regression added). Next-line `;` remains a documented TextMate limitation in `docs/LANGUAGE-SUPPORT.md`. |
| 10 | Low | `D-03` lacked `. X` / `.(X)` / `..5` notes; `SYNTAX-TRACEABILITY.md` had `PENDING` statuses | **FIXED**: Updated `docs/CONFORMANCE.md`, `conformance/divergences.json`, and `docs/SYNTAX-TRACEABILITY.md`. |

## Invariants Verified by Reviewer

- Losslessness (`lex` covers `[0, text.length)`).
- Iterative stack safety in `lex()` and `parse()`, bounded by `DEFAULT_MAX_FILE_SIZE` (4 MiB) and `DEFAULT_MAX_TOKENS` (2,000,000).
- Zero evaluation and zero forbidden Node/network APIs in shipped code.
