# Task M5 — Integrated MDL-Racket Developer Experience (`0.5.0`)

- **Branch**: `m5-runtime-integration`
- **Target Version**: `0.5.0`
- **Base**: `m4-conservative-formatter` (`1ce8fef`)
- **Pinned Reference Runtime**: `mdl_racket` (`f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`)

## Scope

1. **Runtime Adapter (`packages/mdl-runtime`, `@mdl-tools/runtime`)**:
   - Runtime discovery & bounded capability probe (`probeRuntime`).
   - Process execution (`MdlRuntimeRunner`) with `shell: false`, structured argv passing, process-group cleanup, streaming stdout/stderr, interactive stdin, and bounded retained output.
   - Support `#lang mdl` modules via `racket [-S <mdlRacketPath>] <entryFile> [...args]` and historical `.mud`/`.mdl` multi-file `FLOAD` execution via `mdl/loader` (`make-mdl-session` + `mdl-session-load!`).
   - Structured runtime diagnostic translation (`__MDL_DIAG__:{...}`, `mdl-reader: <file>:<line>:<col>: <msg>`, `mdl-<op>: <msg>` + `body of "<file>"` with `hasPosition: false`).
   - Static test discovery (`discoverTestsStatic`) and bounded test execution (`runMdlTests`).
2. **Security & Workspace Trust (`ADR-0014`)**:
   - `untrustedWorkspaces.supported: "limited"` in `vscode-mdl`; all execution and runtime probing strictly gated on `vscode.workspace.isTrusted` + explicit user initiation + local filesystem scheme (`file`).
   - Executable paths (`mdl.runtime.racketPath`, `mdl.runtime.mdlRacketPath`) strictly user/machine-scoped, never overridden by `mdl.project.json` or untrusted workspace settings.
   - `node:child_process` permitted only inside `packages/mdl-runtime/src/` (forbidden in all static packages and non-runtime `vscode-mdl` paths).
3. **VS Code Integration, Examples, Feasibility & Docs**:
   - Commands: `MDL: Check Runtime Installation`, `MDL: Run Current File`, `MDL: Run Project`, `MDL: Stop Execution`, `MDL: Create Project`.
   - Separate `mdl-runtime` `DiagnosticCollection`, VS Code `TaskProvider` (`mdl` type, `ProcessExecution` with no shell interpolation), and `TestController` integration.
   - 5 verified example projects under `examples/` + `mdl-websrv` integration check.
   - `docs/M6-DEBUGGER-FEASIBILITY.md`, `docs/RUNNING-MDL.md`, `docs/TESTING-MDL.md`, M5 evidence reports, and independent adversarial review.

## Acceptance Criteria

- Zero unauthorized execution in Restricted Mode, on file open, save, indexing, or activation.
- Zero shell interpolation; safe handling of spaces and shell metacharacters in paths/args.
- Process cancellation and process-tree cleanup verified.
- All M0–M4 static, conformance, and packaging gates remain green.
- Real `mdl-racket` execution verified across unit, integration, and packaged VSIX tests.
