# ADR-0034: Test CLI Exit Codes and Reporting Contract

- **Status**: Accepted (2026-12-09)
- **Date**: 2026-12-09
- **Context**: Future `mdl-test` CLI (`0.8.0`) needs deterministic exit codes for CI pipelines and a concrete, consumer-verified JUnit XML reporting target.

## Decision

1. **CLI Exit-Code Contract**:
   - `0`: successful test run (all selected tests passed, or see all-skipped rule below).
   - `1`: test failures, uncaught errors, timeouts, or required-but-missing tests.
   - `2`: invalid CLI arguments or invalid `mdl.project.json` configuration.
   - `3`: I/O, missing/incompatible runtime (`testSupported !== true`), `cancelled` / interrupted run, framing error, or internal tooling infrastructure failure.
2. **All-Skipped / Empty Suites**:
   - A suite with **zero** discovered/selected tests (when not explicitly allowed) exits `1` (`no-tests`, never silently `0`).
   - An intentionally **all-skipped** suite (where >= 1 test was discovered and every test reported `skipped`) exits `0` by default with explicit `status: "skipped"` summary, and exits `1` when `--fail-on-empty` / `--strict-skipped` is passed.
3. **JUnit XML Consumer Target & Mapping**:
   - Target **Jenkins JUnit Plugin** and **GitHub Actions `dorny/test-reporter`** (`java-junit` / standard `<testsuites><testsuite name="..." tests="..." failures="..." errors="..." skipped="..." time="..."><testcase classname="..." name="..." time="...">...`) schema.
   - Mapping: `classname` = workspace-relative file path (`<relPath>`), `name` = `<testName>`; `passed` -> `<testcase/>`; `skipped` -> `<skipped/>`; `failed` -> `<failure/>`; `error`, `timeout`, `missing`, `cancelled`, and `infrastructure-failure` -> `<error type="..."/>`.
   - Verification in `0.8.0` must validate against consumer-compatible fixtures (not merely XML well-formedness).

## Consequences

- Provides an unambiguous contract for M7.1–M7.3 CLI and CI integration.
