# Testing MDL Programs in VS Code (`0.5.0`)

`@mdl-tools/runtime` and the VS Code Testing API (`mdl-tests` controller) provide static test discovery and bounded, trust-gated test execution for MDL-Racket projects.

## Static Test Discovery (Zero Evaluation)

Test discovery parses MDL files using `@mdl-tools/syntax` without invoking Racket or evaluating code (project-wide bounded walk via `execution.testPattern`, default `**/*test*.mdl`, plus open documents):

- `<DEFTEST "test-name" ...>`
- `<DEFINE TEST-... () ...>`

Files matching `execution.testPattern` (or `*test*` / containing `<DEFTEST`) are surfaced in the VS Code Test Explorer with source locations.

## Test Execution & Aggregation Contract

1. **File-level execution**: Running a test file or any discovered test item executes the containing test file as a whole in a trusted local workspace (`mdl-tests` profile, bounded by `mdl.runtime.testTimeoutMs`, default `30000 ms`). Individual test-case isolation is not claimed unless implemented in a future milestone; `request.exclude` excludes whole files only when the file itself is excluded.
2. **Markers**: Standard output lines matching the minimal MDL test marker contract are mapped to individual test cases:
   - `MDL-TEST-PASS <name>` -> passed
   - `MDL-TEST-FAIL <name>: <message>` -> failed with message
   - `MDL-TEST-SKIP <name>` -> skipped
3. **Deterministic Failure Semantics (`aggregateTestSuite`)**:
   - Every discovered test always receives a terminal state (`passed`, `failed`, or `skipped`). Any discovered test that fails to emit a marker is marked `failed`.
   - Any `MDL-TEST-FAIL` marker, missing discovered test, malformed `MDL-TEST-*` line, duplicate case name, truncated output, or non-zero exit code causes the suite to **fail** (never a false positive on exit code `0`).

See [examples/05-test-suite](../examples/05-test-suite/tests/math.test.mdl) for a working example.
