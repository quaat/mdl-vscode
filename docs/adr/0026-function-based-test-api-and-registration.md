# ADR-0026: Function-Based Test API and Registration

- **Status**: Proposed (Amended for M7.1, awaiting maintainer approval)
- **Date**: 2026-12-09
- **Context**: Native MDL tests must execute compiled MDL code while preserving source locations, local/global binding semantics, and debugging fidelity without introducing a quoted-formal interpreter or new compiler forms.

## Decision

1. Native MDL tests are ordinary compiled, zero-argument MDL functions (`<DEFINE MY-TEST () ...>`), registered explicitly via `<TEST-REGISTER "name" ,MY-TEST>` (or `<TEST-REGISTER "name" MY-TEST>`).
2. **Callable & ATOM contract**: `TEST-REGISTER` accepts a native MDL string (`mdl-string?` / `mdl-string-view`) and either:
   - a callable value (`procedure?` or `mdl-function?`), or
   - an `ATOM` (`mdl-atom?`) whose global value (`GVAL`) is a callable value.
   Registration validates arity conservatively (zero required positional arguments), rejects duplicate names deterministically, never mutates application bindings, and **never** executes the test body.
3. Callable test bodies are invoked via existing MDL application mechanisms (`mdl-apply-evaluated` / compiled procedure call) inside the test session.
4. No body-style `DEFTEST` syntax, quoted-formal evaluation, or new compiler forms are required. Any future convenience macro must expand to an ordinary compiled function + `TEST-REGISTER` while preserving source locations.

## Consequences

- Verified in M7.0 feasibility spike E1/E2: registering 7 tests kept execution sentinels at `0/0`, and running `TEST-ALPHA` executed only `TEST-ALPHA` (`1/0`).
- Existing `mdl/debug.rkt` breakpoints, stack traces, and `Locals` inspection work directly on test functions.
