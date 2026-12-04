# `@mdl-tools/formatter` (`mdl-fmt`)

Conservative, non-evaluating formatter and standalone CLI for historical MDL and `#lang mdl` (`MDL-Racket`).

## Usage

```bash
mdl-fmt --check src/
mdl-fmt --write src/
mdl-fmt --diff src/main.mdl
mdl-fmt --stdin < input.mdl
```

Exit codes: `0` clean/written, `1` formatting needed (`--check`) or abstained/skipped (`--strict`), `2` CLI/config error, `3` I/O or internal error.
