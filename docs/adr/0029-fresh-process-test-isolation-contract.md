# ADR-0029: Fresh-Process Test Isolation Contract

- **Status**: Accepted (2026-12-09)
- **Date**: 2026-12-09
- **Context**: MDL programs mutate global bindings (`SETG`), OBLISTs, `READ-TABLE`/`PARSE-TABLE`, and channels, which can leak across tests in a shared session.

## Decision

1. Each native test execution (or selected test run) uses a **fresh `racket` subprocess** with a fresh `mdl-session` as the baseline isolation model.
2. Shared-session state restoration is explicitly deferred.
3. External filesystem and network side effects are **not** OS-sandboxed by fresh-process isolation and remain the responsibility of the test author and Workspace Trust boundary.

## Consequences

- Proven in M7.0 E5: a `SETG LEAKED-GLOBAL` mutation in one test process is completely absent (`GASSIGNED?` false) in the next fresh test process.
- Baseline per-test process cost measured on Racket `v9.3 [cs]` is ~1.20s median (see ADR-0030 and `FEASIBILITY-SPIKE.md`).
