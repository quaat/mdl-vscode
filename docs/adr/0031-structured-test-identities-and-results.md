# ADR-0031: Structured Test Identities and Results

- **Status**: Proposed (Amended for M7.1, awaiting maintainer approval)
- **Date**: 2026-12-09
- **Context**: Legacy `MDL-TEST-FAIL <name>: <message>` markers and concatenated string IDs suffer from delimiter ambiguity and lack structured expected/actual values or source attribution.

## Decision

1. **Structured Internal Identity vs. Display Identity**:
   - Do not rely on concatenated delimiter strings (`::`) as the primary internal identity.
   - Runtime test identities are structured objects:
     - `source`: canonical file path
     - `name`: registered test name (human-readable display identity)
     - `registrationIndex`: 0-based registration order within the file
     - `sourceRevision` (optional): content/snapshot identity
     - `requestId`: originating protocol request identifier
   - Workspace-level orchestration (`0.8.0`) adds `workspaceRoot` without mutating the runtime's structured identity.
   - Duplicate test registrations within a file are rejected deterministically.
2. **Status Vocabulary (Runtime vs. Orchestrator)**:
   - **Runtime-originated outcomes**: `passed`, `failed`, `skipped`, `mdl-error`, `host-error`, `load-error`, `quit`, `missing`, `cancelled`.
   - **Orchestrator-synthesized outcomes**: `timeout` (init/body/overall deadline), `cancelled` (user/host abort), `infrastructure-failure` (spawn failure, malformed/oversized frame, unexpected EOF or exit without terminal `testResult`).
3. Native test results emit structured JSON objects containing `requestId`, `test` (structured identity), `status`, `durationMs`, `initDurationMs`, `source`, and bounded `message` / `expected` / `actual` (with truncation indicators).
4. Legacy suites continue to use `MDL-TEST-PASS`/`FAIL`/`SKIP` and `MDL-TEST-V2 <json>`.

## Consequences

- Eliminates colon-parsing ambiguity and enables rich Test Explorer failure diffs.
