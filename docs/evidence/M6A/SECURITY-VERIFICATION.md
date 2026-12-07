# M6A Security Verification

All controls from [docs/LISTENER-THREAT-MODEL.md](../../LISTENER-THREAT-MODEL.md) and [ADR-0016](../../adr/0016-persistent-mdl-listener-architecture.md) were verified:

1. **Workspace Trust / Restricted Mode**:
   - `mdl.startListener`, `mdl.showListener`, `mdl.evaluateSelection`, `mdl.evaluateCurrentForm`, `mdl.loadFileIntoListener`, `mdl.interruptEvaluation`, and `mdl.resetListener` all enforce `assertTrustedLocalExecution(docUri)` before spawning or communicating with a listener.
   - `packages/vscode-mdl/test/integration/restricted.test.ts` asserts every listener command returns `undefined` when `vscode.workspace.isTrusted === false`.
2. **Subprocess & Environment Hardening**:
   - `node:child_process` remains confined to `packages/mdl-runtime/src/` (`npm run lint:codebase` PASS).
   - `shell: false`, `resolveTrustedExecutable` rejects relative paths and NUL bytes, and `buildSafeSpawnEnv` strips `PATH`, `LD_PRELOAD`, `PLTCOLLECTS`, and prototype keys.
   - Zero network sockets, zero `eval` / `new Function` / `vm` / `worker_threads` in shipped bundles.
3. **Filesystem & Symlink Confinement**:
   - `mdl/listener.rkt` (`canonical-path` + `path-within-root?`) resolves symlinks before checking `#lang mdl` or delegating to `mdl-session-load!`, returning `PATH_ESCAPE` on traversal or symlink escapes (verified in `tests/listener_test.rkt`).
   - `mdl.loadFileIntoListener` additionally enforces `readFirstLineWithinRoot` before sending a root-relative path.
4. **Resource & Protocol Bounds**:
   - `MAX_REQUEST_BYTES = 1 MiB`, `MAX_FRAME_BYTES = 4 MiB`, `FrameParser` 16 KiB header limit, `DEFAULT_MAX_QUEUE_DEPTH = 16`, `DEFAULT_MAX_OUTPUT_BYTES_PER_EVAL = 1 MiB`, `DEFAULT_MAX_LISTENER_SESSIONS = 4`.
   - `write-frame!` in `mdl/listener-protocol.rkt` executes under `(parameterize-break #f ...)` so `break-thread` interrupts cannot corrupt stdio framing mid-frame.
