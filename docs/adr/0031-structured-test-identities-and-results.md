# ADR-0031: Structured Test Identities and Results

- **Status**: Proposed (M7.0)
- **Date**: 2026-12-09
- **Context**: Legacy `MDL-TEST-FAIL <name>: <message>` markers suffer from colon ambiguity and lack structured expected/actual values or source attribution.

## Decision

1. Native test identities are scoped by canonical workspace-relative file path + registered test name (`<relPath>::<testName>`), rejecting duplicate registrations within a file as explicit errors.
2. Native test results emit structured JSON objects containing:
   - `requestId` (string)
   - `testId` (string)
   - `status` (`passed | failed | error | skipped | missing | timeout | cancelled`)
   - `durationMs` (number)
   - `source` (`{ file, line?, column? }`)
   - `message` (optional string)
   - `expected` / `actual` (optional `PRIN1`-formatted strings)
3. Legacy suites continue to use `MDL-TEST-PASS`/`FAIL`/`SKIP` and the unambiguous `MDL-TEST-V2 <json>` line format.

## Consequences

- Eliminates colon-parsing ambiguity and enables rich Test Explorer failure diffs.
