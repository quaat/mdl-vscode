# Conformance and Evidence Separation

## Three Distinct Evidence Levels

This project strictly separates three levels of conformance and never
conflates them:

1. **Historical Syntax Conformance** (normative): agreement with *The MDL
   Programming Language* manual (`taradinoc/mdl-docs` @
   `89707367b951ea79bedc71f51ab213886e0f62ce`).
2. **MDL-Racket Reader Agreement** (differential): agreement between
   `packages/mdl-syntax`'s Racket AST projection (`toRacketAst`) and
   `quaat/mdl-racket`'s `mdl/parser.rkt` (@
   `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`) across the fetched corpus and
   synthetic edge cases.
3. **Runtime Semantic Compatibility**: **NOT CLAIMED in Phase 1.** Runtime
   execution and semantic conformance belong to `mdl-racket` and Phase 2+
   integration with `docs/conformance/coverage.json`.

## Documented Divergences (Manual vs MDL-Racket `parser.rkt`)

Every known divergence is also recorded in
[`conformance/divergences.json`](../conformance/divergences.json):

- **D-01 (`!"c` legacy CHARACTER notation)**: Manual §7.6.6 documents `!"`
  followed by a character as an alternate `CHARACTER` literal for historical
  reasons. `mdl/parser.rkt` only handles `!\` and `![`, treating `!"` as a
  splice `!` prefix followed by an unterminated or normal string. Our lexer
  follows the manual (`character` token); `toRacketAst` emulates `parser.rkt`
  when projecting for differential comparison.
- **D-02 (General `#type object` notation)**: Manual §6.2/§7.6.7 allows
  general `#TYPE representation` forms (e.g., `#LIST (1 2)`, `#3 {4 1 7}`).
  `mdl/parser.rkt` lines 206–232 only parse `#DECL (...)`, `#FALSE (...)`,
  `#X {...}`, and `#Letter` followed by digit/`*`/`-`/`+`/`"`; anything
  else becomes an `atom` starting with `#`. Our lexer/parser follows the
  manual (`hashType` + payload); `toRacketAst` emulates `parser.rkt` for
  differential comparison.
- **D-03 (`..X`, `..5`, `. X`, `.(X)` LVAL edge cases)**: Manual §4.3.2 / §7.7.1
  defines `.` as LVAL. In `mdl/parser.rkt` lines 165–171, a literal second `.`
  (`..X`, `..5`) raises a reader error (`..name: LVAL argument must be an ATOM, not a compound form`,
  tracked as `mdl-racket` issue #134), and `. X` / `.(X)` raise `"empty local reference"`.
  Our CST parser parses `..X` as nested `LVal` and `..5` as `LVal(Number(".5"))`
  per the manual; `toRacketAst` flags `..X`/`..5` as `D-03` and rejects `. X`/`.(X)`
  to match `parser.rkt` during differential comparison.
- **D-04 (`!>` outside a segment and `!]` closing `[`)**: Manual §7.2.3
  uses `!]` to close `![` (optional `!`) and §7.7.1 uses `!>` to close
  `!<` (optional `!`). `mdl/parser.rkt` lines 124–129 allow `!>` only on a
  direct segment-payload `FORM` and allow `!]` on `![` (`uvector`). Our
  error-tolerant parser accepts `!>` on a non-segment `FORM` with warning
  `MDL-SYN-006` and `!]` on `[` with warning `MDL-SYN-007` so editing
  remains resilient.
- **D-05 (`%%` without read-eval hook)**: `mdl/parser.rkt` lines 199–200
  refuse `%%` only when `read-eval` is provided; otherwise `%%X` is parsed
  as `percent(percent(X))`. Our lexer treats `%%` as a single `prefix`
  token (`ReadMacro`), and `toRacketAst` projects `%%X` to match `parser.rkt`
  when `read-eval` is `#f`.
- **D-06 (`#lang mdl` first line)**: `#lang mdl` is a Racket module reader
  directive (`mdl/lang/reader.rkt`), not historical MDL syntax. `mdl/parser.rkt`
  does not see `#lang mdl` because `reader.rkt` reads the port after Racket
  consumes the `#lang` line. Our lexer emits a `langLine` token at offset 0.

## Open Questions (Recommended Confusion Probes)

These questions are recorded for investigation in `mdl-racket` by its
reference-investigator role against pinned Confusion (never run here):

- **OQ-01 (`#` and `%` inside PNAMEs)**: Manual §2.6.3.1 lists `#` and `%` as
  non-PNAME characters, whereas `mdl/parser.rkt` only puts `< > ( ) [ ] { } " ; , '`
  in `delimiter?`. Recommended probe: test `A#B` and `A%B` in Confusion `READ`.
- **OQ-02 (`+` sign and >2-digit exponents in numbers)**: Manual §2.6.1–2.6.2
  mentions `-` for negative `FIX` and up to two digits of exponent for
  `FLOAT`. `mdl/compiler.rkt` accepts leading `+` and arbitrary `[0-9]+`
  exponents. Recommended probe: test `+5`, `1E100`, `1.0E+100` in Confusion.
- **OQ-03 (`!>` / `!]` mismatches in Confusion)**: Verify Confusion's exact
  `READ` error or recovery on `<A !>` and `[A !]`.
- **OQ-04 (ITS `^C` / `ESC` trailing bytes in source files)**: Verify how
  Confusion `FLOAD` handles `^C` (`\x03`) padding at EOF in historical ITS
  files (`mit_zork/zork/*`).

## Reproduction Commands

```bash
npm run fetch-corpora
npm run build
npm test
npm run test:differential
```
