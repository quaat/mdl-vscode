# M6B Historical MDL Debugger Conformance Matrix

| MDL Construct / Mechanism | Normative Historical Semantics | M6B Debugger Behavior | Notes / Limitations |
| :--- | :--- | :--- | :--- |
| `EVAL` / `APPLY` | Evaluates `FORM`s, `SEGMENT`s, and applies `SUBR`/`FSUBR`/`FUNCTION` | Step boundaries at `mdl-eval`, `mdl-apply-form`, `mdl-apply-computed`, and compiled expression sites | Zero overhead when `current-mdl-compile-debug?` is `#f` |
| `SUBR` / `FSUBR` / `FUNCTION` / `MACRO` | Built-in vs user `FUNCTION` vs `DEFMAC` macro expansion | `FUNCTION` creates `'function` frame; `DEFMAC` expansion records `'macro-expanded` attribution | Native Racket `SUBR`/`FSUBR` internals are not stepped into (`'runtime-native`) |
| Dynamic Binding (`LVAL` / `GVAL`) | Dynamic binding stack (`current-mdl-locals`) + global value (`current-mdl-globals`) | Separate `Locals` and `Globals` scopes in Variables panel | Inspects actual `current-mdl-locals` / `current-mdl-globals` without modifying them |
| `ACTIVATION` / `FRAME` | Dynamic activation for `FUNCTION`, `PROG`, `REPEAT` (`RETURN`/`AGAIN`/`GO`) | `current-mdl-debug-frames` tracks `'function`, `'prog`, `'repeat`, `'top-level` | Modern IDE frames; does not claim full historical MDL `FRAME` type introspection |
| `OBLIST` & `ATOM` Identity | Case-sensitive `PNAME` + `OBLIST` membership | `OBLISTs` scope lists `ROOT` and active `OBLIST`s with bounded pagination | Side-effect-free; preserves `ATOM` identity |
| `PROG` / `REPEAT` / `GO` / `AGAIN` / `RETURN` | Non-local transfer within owning activation | `parameterize` unwinds `current-mdl-debug-frames` automatically | Verified by recursion + non-local control flow tests |
| `ERROR` / `UNWIND` | Structured error with `UNWIND` cleanup | Caught vs uncaught runtime errors emit structured `'error` stop/diagnostic with stack | `UNWIND` cleanup handlers execute faithfully |
| `%` / `%%` Read-Time Evaluation | Evaluated during `READ`/`FLOAD` | Executed with `'read-eval` attribution; errors preserve reader location | Read-time evaluation in `#lang mdl` happens at compile/read time |
| `LISTEN` | Interactive nested error/break loop | Deferred (`ADR-0025`); use M6A persistent listener for interactive REPL | Debugger focuses on source-level stepping & inspection |
