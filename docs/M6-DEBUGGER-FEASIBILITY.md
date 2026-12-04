# M6 Feasibility Report: Persistent REPL and Source-Level Debugger

- **Scope**: Feasibility assessment for M6 (persistent MDL listener/REPL + Debug Adapter Protocol debugger) against pinned `mdl-racket` (`f17e7b9` / `c75c232`).
- **Conclusion**: **Feasible with targeted upstream `mdl-racket` runtime hooks; NOT achievable safely via TypeScript-only wrappers or source-code rewriting.**

## Technical Challenges & Required Upstream Capabilities

### 1. Persistent Stateful REPL (`LISTEN` / `#%top-interaction`)
- **Current State**: `mdl/lang/main.rkt` explicitly rejects `#%top-interaction` (`mdl: interactive MDL evaluation is not supported: there is no MDL listener (#218)`), and `#lang mdl` modules evaluate once in a non-printing `#%plain-module-begin`.
- **Required for M6**:
  - A persistent MDL listener loop (using `mdl/loader.rkt`'s `mdl-session` globals, locals, atom space, and `OBLIST`s) that reads MDL expressions via `mdl/parser.rkt`, evaluates them in the active session namespace, and prints results with MDL's `PRIN1` (not Racket's `write`).
  - Safe interrupt handling (Ctrl+C / break into nested `ERROR` / `LISTEN` frame without tearing down the session).

### 2. Dynamic Scope & Activation Frames
- **Challenge**: MDL uses dynamic binding (`LVAL` / `.X`, `GVAL` / `,X`, `PROG`/`REPEAT`/`BIND` activation records, `ACTIVATION` / `LVAL` frame lookup) rather than lexical Racket closures alone.
- **Required for M6**:
  - Inspectable activation stack maintained by `mdl/runtime/core.rkt` (`current-mdl-locals`, `current-mdl-function-name`, call frame metadata) exposed over a structured debug channel (e.g. JSON-RPC or DAP-compatible stdin/stdout/socket protocol).

### 3. Non-Local Control Flow (`RETURN`, `AGAIN`, `GO`, `ERROR` / `UNWIND`)
- **Challenge**: MDL `PROG`/`REPEAT` loops and `RETURN`/`AGAIN`/`UNWIND` use Racket continuations/prompts/exceptions.
- **Required for M6**:
  - Stepping (`stepIn`, `stepOver`, `stepOut`) must hook at MDL evaluator dispatch boundaries (`mdl-eval` / `mdl-apply-form`), not Racket bytecode breakpoints, so `AGAIN`/`RETURN` jumps do not lose debugger state.

### 4. Read-Time Evaluation (`%` / `%%`) & Source Mapping
- **Challenge**: `%` and `%%` execute arbitrary MDL at read time; `#lang mdl` runtime errors (`mdl-<op>: ... body of "<file>"`) currently omit MDL source line/column in `mdl/compiler.rkt`.
- **Required for M6**:
  - Preserve MDL source locations (`srcloc` syntax properties) in `mdl/compiler.rkt` so breakpoints and stack frames map back to original `.mdl`/`.mud` lines without unsafe source rewriting or macro instrumentation.

## Why Source-Code Transformations Must Be Avoided

Injecting synthetic `PRINT` or instrumentation forms into user MDL source before execution would alter line numbers, break `%`/`%%` read-time evaluation, perturb `READ-TABLE` / `OBLIST` state, and violate MDL's historical semantics. Breakpoints, stepping, and frame inspection belong in `mdl/runtime/core.rkt` / `mdl/loader.rkt` hooks.
