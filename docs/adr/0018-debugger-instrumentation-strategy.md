# ADR-0018: Debugger Instrumentation Strategy

- **Status**: Accepted (M6B.0)
- **Context**: `mdl-racket` compiles MDL AST nodes (`mdl-node`) via `mdl/compiler.rkt` into Racket expressions calling `mdl/runtime/core.rkt` primitives (`mdl-apply-form`, `mdl-apply-computed`, `mdl-eval`, `mdl-with-bindings`, `mdl-with-prog-activation`, `mdl-lval`, `mdl-gval`, `mdl-return`, `mdl-again`, `mdl-go`, `mdl-unwind`). Both `#lang mdl` (`mdl/lang/reader.rkt`) and historical `FLOAD` (`mdl/loader.rkt`) share `compile-expression` and `core.rkt`.
- **Decision**:
  - Introduce opt-in compile-time parameter `(current-mdl-compile-debug? #f)` in `mdl/compiler.rkt` and runtime parameter `(current-mdl-debug-hook #f)` in `mdl/runtime/core.rkt`.
  - When `current-mdl-compile-debug?` is `#f` (ordinary execution), `compile-expression` emits identical Racket code to baseline with zero runtime overhead and zero semantic changes.
  - When `current-mdl-compile-debug?` is `#t`, `compile-expression` wraps expression/call boundaries with `(mdl-debug-step! <source-desc> (lambda () ...))` and function/`PROG`/`REPEAT` activations with `mdl-with-debug-frame` — **without** rewriting user MDL source, injecting `PRINT` statements, or altering `ATOM` identity, `OBLIST` state, dynamic bindings, or evaluation order.
- **Consequences**: Zero semantic drift and zero overhead in non-debugging execution; unified instrumentation across both `#lang mdl` and `FLOAD` paths.
