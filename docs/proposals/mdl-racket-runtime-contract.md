# Proposal: Upstream MDL-Racket Runtime Capability & Structured Diagnostic Interface

- **Target Repository**: `quaat/mdl-racket` (pinned `f17e7b9` / `c75c232`)
- **Status**: Proposed (non-blocking for M5; `@mdl-tools/runtime` adapts to current `f17e7b9` behavior)

## Current Observations on `mdl-racket`

1. **`#lang mdl` runtime errors omit source line/column**:
   - `mdl-reader:` emits `<file>:<line>:<col>: <message>`.
   - Runtime errors (`mdl-div`, `mdl-error`, `mdl-eval`, etc.) emit `mdl-<op>: <message>` with `body of "<file>"` in the Racket stack context, without source line/column in `#lang mdl` modules.
2. **No `--version` / capability flag on `mdl` CLI**:
   - Detecting MDL-Racket capabilities currently requires probing `(require mdl/lang/main mdl/loader)` via `racket -e`.
3. **Historical `.mud`/`.mdl` `FLOAD` vs `#lang mdl`**:
   - `#lang mdl` (`mdl/lang/main.rkt`) does not bind `FLOAD`; multi-file historical programs require `mdl/loader.rkt` (`make-mdl-session` / `mdl-session-load!`).

## Narrowly Scoped Upstream Improvements Proposed

1. **Structured JSON diagnostic mode** (e.g. `MDL_DIAGNOSTIC_FORMAT=json` or `--diagnostic-format=json` flag in `mdl/loader` and `mdl/lang`): emit machine-readable `{ "schemaVersion": 1, "stage": "...", "file": "...", "line": N, "column": N, "message": "...", "loadChain": [...] }` on stderr instead of relying on stderr text parsing.
2. **Preserve source location syntax properties in `mdl/compiler.rkt`** for `#lang mdl` compiled forms so Racket runtime stack traces and `exn:srclocs` carry MDL source line/column.
3. **Capability subcommand/module** (`racket -l mdl/info --json` or `mdl/version.rkt`) reporting package version, supported language features (`lang-mdl`, `fload-loader`, `test-runner`), and ABI version.
