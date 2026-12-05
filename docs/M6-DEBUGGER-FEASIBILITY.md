# M6 Feasibility Report & Coordinated Upstream Plan: Persistent REPL and Source-Level Debugger

- **Scope**: Planning-only assessment for M6 (**M6A** persistent MDL listener & interactive evaluation; **M6B** source-level debugger & Debug Adapter Protocol integration) against pinned `mdl-racket` (`f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`).
- **Conclusion**: **Feasible with targeted upstream `mdl-racket` runtime hooks; NOT achievable safely via TypeScript-only wrappers or source-code rewriting.**

## Coordinated Two-Stage Roadmap (Planning Only)

### M6A — Persistent MDL Listener & Interactive Evaluation
1. **Persistent Runtime Sessions**: Expose a structured, long-lived session loop in `mdl/loader.rkt` (keeping `mdl-session` globals, locals, atom space, and `OBLIST`s alive across turns without restarting Racket).
2. **Expression Evaluation**: Replace `#%top-interaction` rejection (`#218`) with a dedicated listener entry point that parses input via `mdl/parser.rkt`, evaluates in the active session namespace, and formats output with MDL `PRIN1`.
3. **Interrupt & Reset Semantics**: Support out-of-band interrupt signals (Ctrl+C / break into nested `ERROR` / `LISTEN` frame) and clean session reset (`ERRET` / top-level abort) without terminating the host process.

### M6B — Source-Level Debugger & Debug Adapter Protocol (DAP) Integration
4. **Dynamic Activation-Frame Inspection**: Expose `mdl/runtime/core.rkt` activation stack (`current-mdl-locals`, `current-mdl-function-name`, `ACTIVATION` frames) over a structured JSON/DAP channel.
5. **Global & Local Binding Inspection**: Query `LVAL` (`.X`) in selected activation frames and `GVAL` (`,X`) / `OBLIST` bindings without mutating user state.
6. **Source-Location Preservation**: Preserve MDL `srcloc` syntax properties through `mdl/compiler.rkt` and `mdl/loader.rkt` so breakpoints and stack frames map accurately to `.mdl`/`.mud` lines and columns.
7. **Breakpoints & Stepping**: Hook `mdl-eval` / `mdl-apply-form` dispatch boundaries in `mdl/runtime/core.rkt` for line/function breakpoints and `stepIn`/`stepOver`/`stepOut`.
8. **Non-Local Control-Flow Handling**: Handle `PROG`/`REPEAT` `RETURN`, `AGAIN`, `GO`, and `ERROR`/`UNWIND` continuation jumps without losing debugger frame/stepping state.
9. **Structured Runtime Diagnostics**: Emit machine-readable JSON diagnostics with `srcloc` and call chain on all runtime errors, extending `__MDL_DIAG__` to `#lang mdl` modules as well as `mdl/loader`.

## Why Source-Code Transformations Must Be Avoided

Injecting synthetic `PRINT` or instrumentation forms into user MDL source before execution alters line numbers, breaks `%`/`%%` read-time evaluation, perturbs `READ-TABLE` / `OBLIST` state, and violates MDL's historical semantics. All listener and debugger hooks belong upstream in `mdl-racket`.
