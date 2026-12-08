# ADR-0025: Supported and Deferred Debugger Capabilities

- **Status**: Accepted (M6B.0)
- **Supported in M6B (`0.7.0`)**:
  - Launch & debug `#lang mdl` programs and historical `FLOAD` (`.mud`/`.mdl`) programs.
  - Line breakpoints (`verified`, `relocated`, `pending`, `unverified`).
  - `continue`, `pause`, `stepIn`, `stepOver`, `stepOut`, `terminate` / `disconnect`.
  - Dynamic activation stack traces (`function`, `prog`, `repeat`, `top-level`, `eval`).
  - Side-effect-free bounded inspection of Local bindings, Global bindings, and `OBLIST`s with generation-scoped opaque handles.
  - Structured runtime exception reporting with source locations and stack frames.
  - Saved-source launch semantics (prompting/warning on unsaved dirty buffers).
- **Explicitly Deferred (Post-M6B)**:
  - Conditional breakpoints, hit counts, logpoints, data breakpoints.
  - Watch-expression / Debug Console arbitrary MDL evaluation during pause.
  - Variable mutation (`setVariable`), reverse execution, time-travel debugging.
  - Remote/network debugging, multi-process debugging, nested historical `LISTEN` loop UI.
  - Program standard input (`inputResponse`) during debugging: programs reading from stdin during a debug session are not supported in `0.7.0`.
  - Automatic attaching to an existing persistent listener (optional future enhancement).
