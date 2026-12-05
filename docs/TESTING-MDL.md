# Testing MDL Programs in VS Code (`0.5.0`)

`@mdl-tools/runtime` and the VS Code Testing API (`mdl-tests` controller) provide static test discovery and bounded, trust-gated test execution for MDL-Racket projects.

## Static Test Discovery (Zero Evaluation)

Test discovery parses MDL files using `@mdl-tools/syntax` without invoking Racket or evaluating code (project-wide bounded walk via `execution.testPattern`, default `**/*test*.mdl`, plus open documents):

- `<DEFTEST "test-name" ...>`
- `<DEFINE TEST-... () ...>`

Files matching `execution.testPattern` (or `*test*` / containing `<DEFTEST`) are surfaced in the VS Code Test Explorer with source locations.

## Test Execution & Aggregation Contract

1. **File-level execution (`include`/`exclude`)**: Running a test file or any individual discovered test item executes the containing test file as a whole in a trusted local workspace (`mdl-tests` profile, bounded by `mdl.runtime.testTimeoutMs`, default `30000 ms`). Individual test-case isolation is not claimed for `0.5.0` (source rewriting or injected expressions are intentionally avoided). When `request.include` selects a child test item, unselected sibling tests in `request.exclude` are excluded from Test Explorer reporting, while the containing file still runs as a unit (logged explicitly in the test output).
2. **Discovery Limits & Reconciled Inventory**: Project-wide discovery is bounded to `200` files and `10 MiB` total across all workspace folders and open-document overlays (`1 MiB` per file, `500` tests per file, `50,000` directory entries). Truncated discovery is reported explicitly. Closing an editor removes only its unsaved/editor overlay and preserves project-discovered tests; file creation, deletion, renaming, and workspace-folder removal reconcile the inventory automatically.
3. **Markers**: Standard output lines matching the minimal MDL test marker contract are mapped to individual test cases:
   - `MDL-TEST-PASS <name>` -> passed
   - `MDL-TEST-FAIL <name>: <message>` -> failed with message
   - `MDL-TEST-SKIP <name>` -> skipped
4. **Deterministic Failure Semantics (`aggregateTestSuite`)**:
   - Every discovered test always receives a terminal state (`passed`, `failed`, `skipped`, or `errored`). Any discovered test that fails to emit a marker is marked `failed`.
   - A successful run that discovers and reports zero tests returns `no-tests` (never `passed`) and surfaces an error on the test file item.
   - Any `MDL-TEST-FAIL` marker, missing discovered test, duplicate discovered definition, malformed `MDL-TEST-*` line, duplicate case name, truncated output, or non-zero exit code prevents a `passed` suite status.

See [examples/05-test-suite](../examples/05-test-suite/tests/math.test.mdl) for a working example.
