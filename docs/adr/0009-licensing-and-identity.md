# ADR-0009: Licensing and Extension Identity

- **Status**: Proposed (maintainer to confirm before public release)
- **Date**: 2026-12-03

## Context
`mdl-racket`'s runtime is MIT-0, while Confusion is GPL-3.0 and `mdl-docs` has no license file.

## Decision
- License all new code in this repository under MIT-0 (matching `mdl-racket`).
- Use publisher `quaat` and extension name `mdl-language` (`quaat.mdl-language`).
- Bundle only extracted symbol names, section numbers, and URLs in `data/manual-index.json` (no manual prose).
- Never copy GPL-3.0 Confusion code.

## Alternatives Considered
- MIT or Apache-2.0: MIT-0 aligns directly with `mdl-racket`.

## Consequences
Clean licensing compatible with `mdl-racket`; maintainer confirmation required prior to Marketplace publication.
