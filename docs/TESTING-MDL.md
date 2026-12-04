# Testing MDL Programs in VS Code (`0.5.0`)

`@mdl-tools/runtime` and the VS Code Testing API (`mdl-tests` controller) provide static test discovery and bounded, trust-gated test execution for MDL-Racket projects.

## Static Test Discovery (Zero Evaluation)

Test discovery parses MDL files using `@mdl-tools/syntax` without invoking Racket or evaluating code:

- `<DEFTEST "test-name" ...>`
- `<DEFINE TEST-... () ...>`

Files matching `*test*` in their filename or containing `<DEFTEST` are surfaced in the VS Code Test Explorer with source locations.

## Test Execution Contract

When you run tests in a trusted local workspace (`mdl-tests` profile, bounded by `mdl.runtime.testTimeoutMs`, default `30000 ms`):

1. The runtime executes the test file using `#lang mdl` or `mdl/loader` depending on its header.
2. Standard output lines matching the minimal MDL test marker contract are mapped to individual test cases:
   - `MDL-TEST-PASS <name>` -> passed
   - `MDL-TEST-FAIL <name>: <message>` -> failed with message
   - `MDL-TEST-SKIP <name>` -> skipped
3. Overall suite pass/fail is determined by the process exit code (`0` = pass, non-zero = fail).

See [examples/05-test-suite](../examples/05-test-suite/tests/math.test.mdl) for a working example.
