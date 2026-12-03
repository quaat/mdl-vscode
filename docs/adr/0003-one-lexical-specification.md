# ADR-0003: Single Lexical Specification

- **Status**: Accepted
- **Date**: 2026-12-03

## Context
Both the TypeScript lexer and the TextMate grammar need identical delimiter sets, prefix characters, and numeric literal patterns. Duplicating them manually invites drift.

## Decision
Maintain a single canonical lexical specification in `packages/mdl-syntax/src/spec.ts`, annotated with manual section and `parser.rkt` line references. Both `lexer.ts` and `scripts/build-grammar.mjs` (which generates `mdl.tmLanguage.json` from `mdl.tmLanguage.src.json`) consume `spec.ts`.

Where the manual is ambiguous, token boundaries follow `parser.rkt` and are recorded as `OPEN-QUESTION`. Where the manual is explicit and `parser.rkt` differs, follow the manual and record a `DIVERGENCE`.

## Alternatives Considered
- Maintaining regexes independently in `mdl.tmLanguage.json` and `lexer.ts`: error-prone and violates DRY.

## Consequences
A build/test check ensures `mdl.tmLanguage.json` is never stale relative to `spec.ts`.
