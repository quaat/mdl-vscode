# `@mdl-tools/lint` (`mdl-lint`)

Standalone static linter for historical MDL and modern `#lang mdl` (`MDL-Racket`)
using the shared `@mdl-tools/syntax`, `@mdl-tools/registry`, and `@mdl-tools/analysis`
core.

## Usage

```bash
mdl-lint [--profile historical|mdl-racket] [--config mdl-lint.json] \
  [--rule ID=off|info|warning|error] [--format text|json|sarif] \
  [--fail-on error|warning|info|none] <file|dir>...
```

Exit codes: `0` pass, `1` diagnostics at/above threshold, `2` CLI/config error.
