# Proposal MDL-RACKET-0001: Shared Lexical Specification

**Status: NOT SUBMITTED — requires maintainer review before proposing to `quaat/mdl-racket`.**

## Context

`mdl-vscode` requires a lossless, error-tolerant, non-evaluating parser in
TypeScript (`packages/mdl-syntax`), while `mdl-racket` maintains a strict,
fail-closed Racket reader (`mdl/parser.rkt`). Both tools must agree on MDL
token boundaries, delimiter sets, and number classification rules.

During Phase 1 differential testing (`scripts/differential.mjs`) against
`mdl/parser.rkt` (`f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`), 92 corpus
files were compared (90 `agree`, 2 `racket-error-documented-divergence` for
`..X` issue #134, 0 `MISMATCH`). Keeping this alignment durable as both
repositories evolve motivates a shared machine-readable lexical contract.

## Proposal

1. Export or consume a shared declarative JSON lexical specification
   (structural delimiters, atom-terminating digraphs `!]` and `!>`, reader
   prefixes, and number classification regexes) that both `mdl/parser.rkt` /
   `mdl/compiler.rkt` and `packages/mdl-syntax/src/spec.ts` validate against.
2. Optionally expose `mdl/parser.rkt`'s node kinds and AST JSON schema as a
   stable CLI/library dump in `mdl-racket` (similar to
   `conformance/racket/dump-ast.rkt`) so downstream differential tests do not
   need to maintain a separate Racket wrapper.
3. Investigate open lexical questions `OQ-01`..`OQ-04` (recorded in
   `docs/CONFORMANCE.md`) in `mdl-racket` via pinned Confusion probes.

## Non-goals

- Do not weaken `mdl/parser.rkt`'s fail-closed runtime semantics.
- Do not add Node.js dependencies to `mdl-racket`.
