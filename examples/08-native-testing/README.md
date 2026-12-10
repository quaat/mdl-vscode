# Example 08: Native MDL Testing (`mdl-test`)

Demonstrates M7.1/M7.2 native MDL testing (`"testFramework": "native"` in `mdl.project.json`):

- `tests/math.test.mdl`: `#lang mdl` native test suite with passing (`addition`), skipped (`skipped-demo`), intentionally failing (`intentional-failure`), and runtime-error (`runtime-error-demo`) tests.
- `tests/fload.test.mud`: historical `FLOAD` native test suite (`fload-addition`).
- `tests/legacy_markers.mdl`: legacy stdout-marker test (`mdl-test --framework legacy --file tests/legacy_markers.mdl`).

## Sample Commands

```bash
# Non-executing static discovery
mdl-test --list .

# Executing runtime inventory (runs top-level initialization)
mdl-test --list --list-mode runtime --file tests/math.test.mdl .

# Run only the passing test
mdl-test --file tests/math.test.mdl --name addition .

# Run with JSON or JUnit XML reporting
mdl-test --file tests/math.test.mdl --name addition --reporter json --output test-results.json .
mdl-test --file tests/math.test.mdl --name addition --reporter junit --output test-results.xml .

# Standard CI pipeline check
mdl-lint .
mdl-fmt --check .
mdl-test --file tests/math.test.mdl --name addition --reporter junit --output test-results.xml .
```
