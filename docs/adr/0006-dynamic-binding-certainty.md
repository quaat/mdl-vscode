# ADR-0006: Dynamic Binding and Diagnostic Certainty Policy

- **Status**: Accepted
- **Date**: 2026-12-03

## Context
MDL's dynamic scoping, `SET`/`SETG`/`BIND`, and runtime `OBLIST` manipulation mean static analysis cannot always prove whether a variable is bound.

## Decision
Every diagnostic emitted by `mdl-syntax` and future `mdl-analysis` carries `certainty: "proven" | "likely" | "unknown"`. Only proven lexical/syntactic errors receive `Error` severity. Unbound or undefined names are never reported as errors.

## Alternatives Considered
- Treating unresolved names as errors: produces false positives on valid MDL code using dynamic bindings or `FLOAD` globals.

## Consequences
High signal-to-noise diagnostics; Phase 1 emits only `proven` syntax diagnostics (`MDL-SYN-001`..`008`).
