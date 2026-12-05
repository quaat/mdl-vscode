# ADR-0014: Trusted Runtime Execution & Workspace Trust Boundary

## Status
Accepted (M5 — `0.5.0`)

## Context
Running MDL programs via MDL-Racket (`racket`) executes arbitrary code with the OS permissions of the host process. Previously (M0–M4), `mdl-vscode` was purely static and declared `untrustedWorkspaces.supported: true`. Introducing execution and runtime probing changes the threat model.

## Decision

1. **Workspace Trust**:
   - `packages/vscode-mdl/package.json` declares `capabilities.untrustedWorkspaces.supported: "limited"` with `restrictedConfigurations: ["mdl.runtime.racketPath", "mdl.runtime.mdlRacketPath", "mdl.runtime.env"]`.
   - Static features (syntax highlighting, CST parsing, semantic analysis, linting, hover, completions, navigation, formatting, object-aware commenting) continue to work in Restricted Mode with zero process spawning.
   - Every execution command (`MDL: Check Runtime Installation`, `MDL: Run Current File`, `MDL: Run Project`, `MDL: Stop Execution`, `MDL: Create Project`) and the `TestController` run handler MUST check `vscode.workspace.isTrusted` immediately before spawning any process and refuse execution in untrusted or virtual (`!file:`) workspaces.
   - **Automatic-task protection (`MdlTaskProvider` deferred)**: VS Code's public `TaskProvider.resolveTask` API does not reliably expose `runOptions.runOn` (`folderOpen`) to contributed task providers. Rather than risking automatic `folderOpen` execution in a trusted workspace, the contributed `mdl` task provider is deferred (`taskDefinitions` removed from `package.json`).
2. **No Automatic Execution**:
   - Extension activation, document open/change/save, workspace indexing, and static test discovery (`discoverTestsStatic`) NEVER spawn `racket` or evaluate MDL code.
3. **Executable & Environment Containment**:
   - `racketPath` and `mdlRacketPath` are user/machine-scoped VS Code settings only. `mdl.project.json` MUST NOT specify executable paths.
   - `mdl.project.json` `execution.env` rejects loader/hijacking variables (`PATH`, `PATHEXT`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`, `PLTCOLLECTS`, `PLTADDONDIR`, `PLTUSERHOME`, `RACKET_EXE`).
   - All child processes use `child_process.spawn` or VS Code `ProcessExecution` with `shell: false` and explicit argument arrays. Path arguments passed to Racket `mdl/loader` are passed exclusively via `current-command-line-arguments`, never interpolated into `-e` expressions.
4. **Package Isolation**:
   - `node:child_process` is permitted ONLY inside `packages/mdl-runtime/src/`. Static packages (`mdl-syntax`, `mdl-registry`, `mdl-analysis`, `mdl-workspace`, `mdl-formatter`, `mdl-lint`, `mdl-language-server`) and non-runtime `vscode-mdl` files remain strictly forbidden from importing `child_process`, `vm`, `eval`, `new Function`, `worker_threads`, or Node network modules.
5. **Not a Sandbox**:
   - Workspace Trust authorizes user-initiated execution; it is NOT an OS process sandbox. Trusted MDL programs run with the privileges of the VS Code extension host process.
