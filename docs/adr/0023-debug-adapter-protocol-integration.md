# ADR-0023: Debug Adapter Protocol Integration

- **Status**: Accepted (M6B.0)
- **Context**: VS Code's native Run and Debug UI communicates via the Debug Adapter Protocol (DAP).
- **Decision**:
  - Introduce a dedicated workspace package `packages/mdl-debug-adapter` (`@mdl-tools/debug-adapter`), independent of `vscode` APIs so it can run standalone over stdio (`Content-Length` framing) or in-process for tests.
  - Reuse `@mdl-tools/runtime` for trusted executable resolution, `buildSafeSpawnEnv`, `FrameParser`, `encodeFrame`, and process-tree cleanup.
  - Implement mandatory DAP requests/events (`initialize`, `launch`, `configurationDone`, `setBreakpoints`, `threads`, `stackTrace`, `scopes`, `variables`, `continue`, `pause`, `next`, `stepIn`, `stepOut`, `disconnect`, `terminate`, and `stopped`/`continued`/`output`/`breakpoint`/`exited`/`terminated` events).
  - Advertise only implemented capabilities (`supportsConfigurationDoneRequest: true`; explicitly `false` for conditional breakpoints, data breakpoints, evaluate/watch, stepBack, setVariable).
- **Consequences**: Clean DAP translation layer testable directly against real `mdl-racket` without VS Code, bundled into `packages/vscode-mdl/dist/debugAdapter.js`.
