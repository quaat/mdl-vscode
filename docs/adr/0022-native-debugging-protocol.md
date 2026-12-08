# ADR-0022: Native Debugging Protocol

- **Status**: Accepted (M6B.0)
- **Context**: `mdl-racket` must remain independent of VS Code and DAP-specific schemas while providing a responsive control channel even when user MDL execution is paused at a breakpoint.
- **Decision**:
  - Implement `mdl/debug-protocol.rkt` using the hardened M6A.4 `Content-Length` UTF-8 JSON stdio framing (`MAX_HEADER_BYTES = 16 KiB`, `MAX_REQUEST_BYTES = 1 MiB`, `MAX_FRAME_BYTES = 4 MiB`, `parameterize-break #f` around `write-frame!`, incremental UTF-8 `split-complete-utf8` output ports).
  - Run MDL execution on a dedicated worker thread while the protocol main loop stays responsive on `stdin` for `pause`, `setBreakpoints`, `stackTrace`, `scopes`, `variables`, `source`, `continue`, `stepIn`, `stepOver`, `stepOut`, `terminate`, and `inputResponse`.
  - When paused, the worker thread waits on a Racket semaphore/channel (`pause-resume-sema`), allowing inspection of frozen frame/variable snapshots without mutating runtime state.
- **Consequences**: Zero deadlocks between paused execution, control requests, and program output; clean separation between Racket runtime protocol and DAP.
