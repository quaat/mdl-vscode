# ADR-0002: Shared Analysis Core in TypeScript, Not Racket

- **Status**: Accepted
- **Date**: 2026-12-03

## Context
Basic VS Code editing features must work without Racket or MDL-Racket installed. Additionally, `mdl-racket`'s `mdl/parser.rkt` is fail-closed by design (dropping comments/whitespace and raising an error on the first syntax issue), which is unsuitable for lossless, error-tolerant editing and linting.

## Decision
Implement the shared syntax and future analysis core in TypeScript (`packages/mdl-syntax`, `packages/mdl-analysis`), running natively in Node/VS Code. Keep `mdl/parser.rkt` as the runtime reader and conformance oracle validated via differential tests.

## Alternatives Considered
- Invoking `racket` as a subprocess: violates the no-Racket requirement for Phase 1 and fails on incomplete code.
- Compiling Racket to WASM: heavy toolchain overhead for basic editing and still unsuitable with a fail-closed reader.

## Consequences
Zero runtime dependency on Racket for users; differential testing (`scripts/differential.mjs`) is required to prevent lexical drift from `mdl/parser.rkt`.
