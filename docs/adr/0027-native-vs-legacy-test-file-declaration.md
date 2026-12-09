# ADR-0027: Native Versus Legacy Test-File Declaration

- **Status**: Accepted (2026-12-09)
- **Date**: 2026-12-09
- **Context**: `mdl-vscode` currently supports legacy marker-based test files (`MDL-TEST-PASS`, `MDL-TEST-FAIL`, `MDL-TEST-SKIP`, and `MDL-TEST-V2`) that execute as whole files via `racket <file>` or `mdl/loader`.

## Decision

1. Native test execution is strictly opt-in. Legacy marker-based suites must **never** be silently reinterpreted as native suites.
2. Native test suites will declare their mode explicitly (e.g. via `mdl.project.json` `"testFramework": "native"` or explicit test runner invocation), keeping `"legacy-markers"` as the default for existing projects.
3. Legacy `DEFTEST` forms discovered statically remain classified as `static-candidate` (not a native runtime primitive) and `MDL-TEST-V2 <json>` resolves v1 colon ambiguity for legacy suites.

## Consequences

- Zero breaking changes for existing `0.7.x` marker-based suites.
- Clear boundary between whole-file legacy execution and individual-test native execution.
