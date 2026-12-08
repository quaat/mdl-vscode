# ADR-0024: Debugger Security and Lifecycle

- **Status**: Accepted (M6B.0)
- **Context**: Launching a debugger executes user MDL code and inspects runtime state.
- **Decision**:
  - Extend ADR-0014 to debugger execution:
    - Require explicit user action + `vscode.workspace.isTrusted === true` + local `file:` scheme. Restricted Mode refuses all debug sessions.
    - Executable configuration (`racketPath`, `mdlRacketPath`) is strictly user-scoped (`readUserScopedRuntimeConfig`); `launch.json` and `mdl.project.json` cannot override executables or `FORBIDDEN_ENV_KEYS`.
    - `shell: false`, zero network sockets, bounded frames/handles/inspection depth, and process-tree cleanup (`killProcessTree`) when `terminate` / `disconnect` / adapter signal handlers (`SIGTERM`/`SIGINT`/`SIGHUP`) fall back from graceful RPC termination or on extension `deactivate`.
    - Variable/OBLIST inspection is strictly side-effect-free: never invoke user-defined `EVALTYPE`, `APPLYTYPE`, `PRINTTYPE`, or arbitrary MDL evaluation during inspection.
- **Consequences**: Expanding variables in the Variables panel cannot trigger side effects or arbitrary code execution; untrusted workspaces remain completely safe.
