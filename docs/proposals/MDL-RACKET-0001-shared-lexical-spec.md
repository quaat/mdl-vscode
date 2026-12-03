# Proposal MDL-RACKET-0001: Shared Lexical Specification

**Status: NOT SUBMITTED — requires maintainer review before proposing to `quaat/mdl-racket`.**

## Context

`mdl-vscode` requires a lossless, error-tolerant, non-evaluating parser in
TypeScript (`packages/mdl-syntax`), while `mdl-racket` maintains a strict,
fail-closed Racket reader (`mdl/parser.rkt`). Both tools must agree on MDL
token boundaries, delimiter sets, and number classification rules.

## Proposal

1. Export or consume a shared declarative JSON lexical specification
   (delimiters, atom-terminating digraphs `!]` and `!>`, reader prefixes,
   and number classification regexes) that both `mdl/parser.rkt` /
   `mdl/compiler.rkt` and `packages/mdl-syntax` validate against.
2. Optionally expose `mdl/parser.rkt`'s node kinds and AST JSON schema as a
   stable CLI/library dump in `mdl-racket` so downstream differential tests do
   not need to maintain a separate `dump-ast.rkt` wrapper.

## Non-goals

- Do not weaken `mdl/parser.rkt`'s fail-closed runtime semantics.
- Do not add Node.js dependencies to `mdl-racket`.
