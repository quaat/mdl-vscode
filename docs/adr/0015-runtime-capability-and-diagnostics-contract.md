# ADR-0015: MDL-Racket Runtime Capability & Diagnostics Contract

## Status
Accepted (M5 — `0.5.0`)

## Context
M5 integrates `mdl-vscode` with an installed MDL-Racket runtime (`f17e7b9`, tested on Racket v9.3 CS and v8.10 BC) without bundling an unapproved runtime distribution or modifying `mdl-racket`.

## Decision

1. **Runtime Discovery (`probeRuntime`)**:
   - Probes `racket --version` (extracting version string and `[cs]`/`[bc]` VM mode) and `racket [-S <mdlRacketPath>] -e "(require mdl/lang/main mdl/loader) (displayln 'mdl-ok)"` under a bounded timeout (default `10,000 ms`).
   - Maps failures to structured codes: `RACKET_NOT_FOUND`, `INVALID_EXECUTABLE`, `MDL_PACKAGE_MISSING`, `PROBE_TIMEOUT`, `PROBE_FAILED`.
2. **Execution Modes**:
   - **`#lang mdl` module files**: Executed directly via `racket [-S <mdlRacketPath>] <entryFile> [...args]`. Note that `mdl/lang/main.rkt` uses `#%plain-module-begin`, rejects `#%top-interaction`, and does not bind `FLOAD`.
   - **Historical `.mud`/`.mdl` multi-file projects (without `#lang mdl`)**: Executed via `mdl/loader.rkt` (`make-mdl-session` + `mdl-session-load!`), passing `<rootDir>` and `<relEntry>` via `current-command-line-arguments`. Never silently prepends `#lang mdl` or rewrites source files.
3. **Diagnostic Translation (`parseRuntimeDiagnostics`)**:
   - **Loader structured JSON**: `__MDL_DIAG__:{...}` emitted by the loader wrapper on `exn:fail:mdl-load` provides exact `file`, `line`, `column`, `stage`, `classification`, `load_chain`, and `exception`.
   - **Reader errors**: `mdl-reader: <file>:<line>:<col>: <message>` provides exact 1-based line and column.
   - **Runtime errors**: `mdl-<op>: <message>` with `body of "<file>"` provides no line/column; `hasPosition` MUST be `false` and the editor MUST NOT fabricate a source line/column.
   - Runtime diagnostics live in a dedicated `mdl-runtime` `DiagnosticCollection`, separate from static `mdl-lint` diagnostics, and are cleared when a source document changes or a new run starts.
4. **Testing Contract**:
   - Static discovery (`discoverTestsStatic`) parses `<DEFTEST "name" ...>` and `<DEFINE TEST-... () ...>` via `@mdl-tools/syntax` without evaluation.
   - Test execution runs with a bounded timeout (default `30,000 ms`) and parses `MDL-TEST-PASS <name>`, `MDL-TEST-FAIL <name>: <message>`, and `MDL-TEST-SKIP <name>` lines, falling back to file-level exit status when no markers are emitted.
