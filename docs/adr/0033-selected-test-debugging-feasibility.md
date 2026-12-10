# ADR-0033: Selected-Test Debugging Feasibility

- **Status**: Accepted (2026-12-09)
- **Date**: 2026-12-09
- **Context**: Developers want to set breakpoints in a single MDL test function, step into application helpers, and inspect locals without running unrelated tests.

## Decision

1. Debugging a selected compiled zero-arg test function (`TEST-ALPHA`) via existing `mdl/debug-protocol` (`mdl/debug.rkt`) is **feasible without new compiler infrastructure**:
   - M7.0 E6 verified breakpoint hit inside `TEST-ALPHA` (line 7), `stepIn` into helper `DOUBLE-IT` (line 4), `Locals` inspection (`X = 21`), and `continue` to `exitCode = 0`.
2. Production Test Explorer debugging integration requires only a small `mdl/debug-protocol` `launch` extension (`mode: "test"`, `testName: "<name>"`) to invoke only the selected registered test function instead of executing the file's top-level runner.
3. Per D-M7-04, production Test Explorer debugging integration is deferred to `0.8.1` (after `0.8.0` native testing & CLI).

## Consequences

- Clear, low-risk path to `0.8.1` test debugging without touching the compiler.
