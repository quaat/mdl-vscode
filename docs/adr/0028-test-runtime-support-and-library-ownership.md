# ADR-0028: Test Runtime Support and Library Ownership

- **Status**: Accepted (2026-12-09)
- **Date**: 2026-12-09
- **Context**: Native MDL test assertions, registration, and error containment require MDL-side primitives (`TEST-REGISTER`, `TEST-ASSERT`, `TEST-ASSERT-EQ`) and Racket-side session orchestration.

## Decision

1. `quaat/mdl-racket` owns the runtime testing module (`mdl/test` / `mdl/test-protocol`) and `TEST-*` primitives, exposed cleanly via `mdl/capabilities` (`testSupported: true`, `testProtocolVersions: ["1.0"]`).
2. `quaat/mdl-vscode` (`@mdl-tools/runtime`) owns host-side discovery, process orchestration, timeout/kill enforcement, and IDE/CLI reporting.
3. Production integration in `mdl-racket` requires separate upstream PRs, `make test` / `make m4-check` regression passes, and independent review; experimental spike code remains on an unmerged branch.

## Consequences

- Keeps `mdl-vscode` free of any TypeScript MDL evaluator.
- Preserves `mdl-racket`'s historical Zork and `#lang mdl` non-printing semantics.
