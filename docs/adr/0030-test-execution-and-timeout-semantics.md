# ADR-0030: Test Execution and Timeout Semantics

- **Status**: Proposed (M7.0)
- **Date**: 2026-12-09
- **Context**: Non-terminating MDL tests (`<REPEAT () T>`) and host-level errors must be contained deterministically without hanging CI or VS Code Test Explorer.

## Decision

1. Distinguish outcomes explicitly:
   - `passed`: test function returned normally without assertion failure or uncaught error.
   - `failed`: `TEST-ASSERT` / `TEST-ASSERT-EQ` raised `exn:fail:mdl-test-assertion` (carries `message`, `expected`, `actual`).
   - `error`: uncaught MDL `ERROR` or Racket host exception (`exn:fail?`).
   - `skipped`: explicitly skipped.
   - `timeout` / `cancelled` / `infrastructure-failure`: host-enforced deadline or cancellation via `killProcessTree`.
2. Each test execution has a bounded host-enforced timeout (`DEFAULT_TEST_TIMEOUT_MS = 30_000`, configurable within `[1000, 600_000]` ms) that terminates the process tree cleanly.
3. With 1.20s median per-process startup on Racket `v9.3 [cs]`, a 10-test sequential suite takes ~12.0s and a 50-test sequential suite takes ~60.2s (acceptable for initial `0.8.0` sequential execution; parallel workers remain a post-`0.8.0` optimization).

## Consequences

- Verified in M7.0 E3/E5: `TEST-HANG` terminated cleanly via process kill at the 400ms test deadline, and `TEST-FAIL-ASSERT` / `TEST-HOST-ERR` were contained without blocking subsequent tests.
