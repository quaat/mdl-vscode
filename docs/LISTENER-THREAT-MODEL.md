# MDL Listener Security & Lifecycle Threat Model (M6A)

## Trust Boundary
1. **Workspace Trust Mandatory**: Listener startup, runtime probing, interactive evaluation, and session file loading are strictly forbidden in Restricted Mode (`!vscode.workspace.isTrusted`) and virtual workspaces (`uri.scheme !== "file"`).
2. **Explicit User Initiation Only**: No listener process is spawned on extension activation, file open, file edit, file save, or test discovery.
3. **Executable & Env Containment**: `racketPath` and `mdlRacketPath` are read strictly from user/machine settings (`inspect(...).globalValue`), resolved via `resolveTrustedExecutable()` (`shell: false`), and stripped of loader/hijacking env variables (`LD_PRELOAD`, `PLTCOLLECTS`, `PLTCONFIGDIR`, `PATH`, etc.).
4. **Protocol Isolation**: `OUTCHAN` and stdio streams inside the listener subprocess are captured and framed; user MDL output cannot forge protocol messages. No host Racket `eval` of protocol-supplied Racket expressions is permitted — only `parse-mdl` -> `compile-node` -> `eval` in the MDL session.
5. **Session Lifecycle & Cleanup**: One independent Racket process per workspace folder (plus one for standalone files). Workspace folder removal, `MDL: Stop Listener`, `MDL: Reset Listener`, and `deactivate()` terminate listener process trees cleanly. Failed sessions never auto-restart and replay prior expressions.
6. **Not an OS Sandbox**: Trusted MDL code runs with the OS privileges of the VS Code extension host process.
