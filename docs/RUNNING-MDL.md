# Running MDL Programs in VS Code (`0.5.1`)

MDL Language Support integrates with an external, user-installed [MDL-Racket](https://github.com/quaat/mdl-racket) runtime to execute `#lang mdl` modules and historical `.mud`/`.mdl` multi-file projects.

> [!IMPORTANT]
> Running MDL code executes real programs on your machine. Workspace Trust is required, and Restricted Mode disables all execution and runtime probing while preserving static editing, linting, and formatting.

## Prerequisites

1. **Racket** (see [COMPATIBILITY-MATRIX.md](COMPATIBILITY-MATRIX.md) for verified `8.10 BC`, `8.14 CS`, `9.3 CS`, and informational `7.9 BC` status).
2. **MDL-Racket**: either installed as a Racket package (`raco pkg install --auto --link ...`) or checked out locally and configured via user/machine setting `mdl.runtime.mdlRacketPath`.
3. **Trusted Workspace**: `mdl-vscode` never spawns `racket` in Restricted Mode or virtual workspaces.

> [!NOTE]
> For legacy test suites (`MDL-TEST-PASS`, `MDL-TEST-FAIL`, `MDL-TEST-SKIP`), `MDL-TEST-FAIL <name>: <message>` splits at the first colon and is therefore ambiguous when a test name contains `:`. Use the versioned `MDL-TEST-V2 {"name":...,"status":...,"message":...}` line format when test names may contain colons.

## Commands

- **`MDL: Check Runtime Installation`** (`mdl.checkRuntime`): runs a bounded capability probe (`racket --version` and `(require (only-in mdl/lang/main) mdl/loader)`) and reports Racket version, VM (`cs`/`bc`), and MDL-Racket readiness.
- **`MDL: Run Current File`** (`mdl.runCurrentFile`, editor title play button):
  - If line 1 begins with `#lang mdl`, executes `racket [-S <mdlRacketPath>] <file> [...args]`. Note that `#lang mdl` modules do not automatically print top-level expression values; use explicit MDL output operations (`PRIN1`, `PRINC`, `PRINT`, `CRLF`) to display results.
  - Otherwise, executes via `mdl/loader` (`make-mdl-session` + `mdl-session-load!`) for historical `.mud`/`.mdl` `FLOAD` chains without rewriting or prepending `#lang mdl`.
  - Execution terminals remain open after a program finishes (including runtime errors and launch failures) so you can inspect output and status, and can be closed manually when finished.
- **`MDL: Run Project`** (`mdl.runProject`): runs `execution.entryPoint` (or `entryPoints[0]`) from `mdl.project.json`, prompting to save unsaved edits before detecting `#lang mdl` vs `FLOAD` mode.
- **`MDL: Stop Execution`** (`mdl.stopExecution`): terminates active MDL execution sessions and process groups.
- **`MDL: Create Project`** (`mdl.createProject`): scaffolds a new `mdl.project.json`, `#lang mdl` entry point, test file, and `README.md` without overwriting existing files.

## Configuration & Security

- **User/Machine Settings** (never overridable by workspace or `mdl.project.json`):
  - `mdl.runtime.racketPath` (default `"racket"`)
  - `mdl.runtime.mdlRacketPath` (optional local `mdl-racket` checkout path)
  - `mdl.runtime.testTimeoutMs` (default `30000`)
- **Project Settings (`mdl.project.json` -> `execution`)**:
  - `entryPoint`: workspace-relative entry file
  - `workingDirectory`: workspace-relative working directory (no `..` traversal)
  - `args`: argument array passed without shell interpolation
  - `env`: environment overrides (rejects `PATH`, `LD_PRELOAD`, `PLTCOLLECTS`, etc.)
  - `testPattern`: workspace-relative glob for test files
- **Unsaved Changes**: running a dirty file prompts to save first or cancels, ensuring stale on-disk files are never silently executed.

## Runtime Diagnostics

Reader errors (`mdl-reader: <file>:<line>:<col>: <msg>`) and `mdl/loader` structured errors (`__MDL_DIAG__:{...}`) map to exact source positions in the dedicated `mdl-runtime` diagnostic collection (separate from static `mdl-lint` diagnostics). Runtime errors without source locations (`mdl-<op>: <msg>`) are reported without fabricating line/column numbers, and stale runtime diagnostics clear when you edit the file or start a new run.
