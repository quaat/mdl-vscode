# ADR-0030: Test Execution and Timeout Semantics

- **Status**: Proposed (Amended for M7.1, awaiting maintainer approval)
- **Date**: 2026-12-09
- **Context**: Non-terminating MDL tests (`<REPEAT () T>`), hanging file initialization, and host-level errors must be contained deterministically without mistaking process startup kills for test-body interruption.

## Decision

1. Distinguish outcomes explicitly:
   - `passed`: test function returned normally without assertion failure or uncaught error.
   - `failed`: `TEST-ASSERT` / `TEST-ASSERT-EQ` raised `exn:fail:mdl-test-assertion` (carries `message`, `expected`, `actual`).
   - `mdl-error` / `host-error` (or `error`): uncaught MDL `ERROR` vs Racket host exception (`exn:fail?`).
   - `load-error`: reader, compiler, loader, or registration failure during initialization.
   - `quit`: unexpected `<QUIT>` (`mdl-quit-signal?`).
   - `skipped`: explicitly skipped via `TEST-SKIP`.
   - `missing`: requested test name was not registered.
   - `timeout` / `cancelled` / `infrastructure-failure`: host-enforced deadline, cancellation, or framing/exit failure.
2. **Four Distinct Deadlines**:
   - **Initialization deadline**: bounds runtime startup + file loading/registration before `testStarted`.
   - **Test-body execution deadline**: starts only when the runtime emits `{"event":"testStarted",...}` immediately before entering the selected test body.
   - **Overall subprocess deadline**: hard upper bound across the entire child process lifetime.
   - **Bounded cleanup deadline**: grace period for `SIGTERM` -> `SIGKILL` process-tree termination and exit confirmation.
3. With ~1.21s median per-process cost on Racket `v9.3 [cs]`, a 10-test sequential suite takes ~12.1s and a 50-test sequential suite takes ~60.4s (acceptable for initial `0.8.0` sequential execution; parallel workers remain a post-`0.8.0` optimization).

## Consequences

- Verified in M7.0 E3/E5: `TEST-HANG` terminated cleanly via process kill at the 400ms test deadline, and `TEST-FAIL-ASSERT` / `TEST-HOST-ERR` were contained without blocking subsequent tests.
