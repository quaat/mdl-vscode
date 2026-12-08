# ADR-0021: Breakpoint and Stepping Semantics

- **Status**: Accepted (M6B.0)
- **Context**: Developers need reliable line breakpoints and `continue`, `pause`, `stepIn`, `stepOver`, and `stepOut` controls that respect MDL's evaluator, recursion, `PROG`/`REPEAT`, `GO`/`AGAIN`/`RETURN`, and `UNWIND`.
- **Decision**:
  - During debug compilation (`current-mdl-compile-debug? #t`), register every compiled `mdl-source-loc` (per canonical `source` and `line`) in an executable-location table on the debug session.
  - Breakpoint resolution classifies each requested `(source, line)` as:
    - `verified`: exact line has executable MDL forms.
    - `relocated`: next executable line in the same file (or verified within executable span) when requested line is whitespace/comment inside a loaded file, reporting actual line.
    - `pending`: file not yet loaded (e.g. future `FLOAD`); resolved when loaded.
    - `unverified`: file loaded and no executable location exists at/after requested line.
  - Stepping modes compare `(frame-depth, step-target-depth)` at each `mdl-debug-step!` boundary:
    - `stepIn`: stop at next executable boundary at any depth.
    - `stepOver`: stop at next boundary where `(length (current-mdl-debug-frames)) <= target-depth`.
    - `stepOut`: stop at next boundary where `(length (current-mdl-debug-frames)) < target-depth`.
    - `pause`: sets an atomic pause flag checked at every `mdl-debug-step!` boundary.
- **Consequences**: Stepping works naturally across recursion, `GO`/`AGAIN`/`RETURN`, and `UNWIND` without terminating or replaying the program.
