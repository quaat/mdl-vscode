# ADR-0019: Source-Location Identity and Preservation

- **Status**: Accepted (M6B.0)
- **Context**: `mdl/parser.rkt` records 1-based `line` and `column` on `mdl-node`, while `mdl/compiler.rkt` previously discarded node locations after compilation except for static `exn:fail:mdl-compiler` errors.
- **Decision**:
  - Define an immutable `mdl-source-loc` descriptor carrying:
    - `source`: canonical file path, root-relative name, or virtual descriptor (`<listener>`).
    - `line`, `column` (1-based; `#f` when unavailable).
    - `end-line`, `end-column` (optional when known).
    - `attribution`: explicit category `'original | 'macro-expanded | 'dynamic | 'runtime-native | 'unknown`.
  - Preserve `mdl-source-loc` across `compile-expression`, macro expansion (`DEFMAC`), `EVAL` of constructed `FORM`s (`'dynamic`), `%` read-time evaluation, and `FLOAD` chains.
  - Never fabricate line/column numbers when source locations are absent (`'dynamic` / `'unknown` / `'runtime-native`).
- **Consequences**: Breakpoints, stack traces, and runtime error diagnostics report exact, honest source attribution across `#lang mdl`, `FLOAD`, and macros.
