# ADR-0005: OBLIST-Qualified ATOMs

- **Status**: Accepted
- **Date**: 2026-12-03

## Context
MDL atoms can carry `!-` OBLIST trailers (e.g., `WALK-IN!-WORDS`, recursive `B!-A!-OB`, or ROOT `TOPLEVEL!-`), and `\` escapes are stripped before trailer splitting (`resolve-pname` in `mdl/runtime/core.rkt`).

## Decision
`lexer.ts` unescapes `\` sequences to produce `pname` and splits on `!-` in the processed string to populate `trailers: string[]` (`""` represents the ROOT OBLIST `!-`separator). Phase 2 static identity uses `(pname, trailerPath)` when qualified, or marks unqualified atoms as dynamically resolved via `.OBLIST`.

## Alternatives Considered
- Treating `A!-B` as an opaque string: loses namespace information needed for Phase 2/3 navigation and diagnostics.

## Consequences
Accurate representation of historical Zork `!-WORDS` and `!-` ROOT atoms from Phase 1 onward.
