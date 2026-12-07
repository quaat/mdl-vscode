# MDL-Racket Listener Semantics Conformance Matrix (M6A.0)

Normative reference: *The MDL Programming Language* (Galley & Pfister, Ch. 11, 15, 16, 17).
Executable reference: pinned Confusion (`mdlzork` `bdcd4a6`) & `mdl-racket` (`f17e7b9`).

| Capability / Behavior | Historical Manual Requirement | Existing `mdl-racket` (`f17e7b9`) | M6A.1 Listener Support | Notes / Disposition |
| --- | --- | --- | --- | --- |
| Reader framing & multiline objects | Ch. 11/17: complete reader objects, strings, escapes, comments, chars, `%`/`%%` | `mdl/parser.rkt` (`parse-mdl`) | Supported (`mdl-listener-eval!`) | Uses native `parse-mdl`; no regex reader |
| `ATOM` & `OBLIST` identity | Ch. 15: persistent `ATOM` interning & `.OBLIST` path | `mdl-session-atoms` in `mdl/loader.rkt` | Supported (preserved across evals) | Isolated per session |
| Global bindings (`SETG`, `DEFINE`, `DEFMAC`) | Ch. 4/9: persistent `GVAL` & function/macro bindings | `mdl-session-globals` + namespace | Supported (preserved across evals) | Top-level definitions persist |
| Temporary function-local bindings | Ch. 5/9: activation locals bound during call only | `current-mdl-locals` stack | Supported (do not leak past call) | Listener-level locals persist; call locals unwind |
| Native `PRIN1` result rendering | Ch. 11.1.2.2: historical MDL syntax printing | `mdl-prin1` in `mdl/runtime/core.rkt` | Supported (`mdl-value->prin1-string`) | Never Racket `write`/`print` |
| Explicit program output vs result | Ch. 11/16: `PRINC`/`PRIN1`/`PRINT`/`CRLF` write to `OUTCHAN`; listener prints result | `make-mdl-session #:output-port` | Supported (distinct `output` events & `results`) | Output cannot forge protocol frames |
| Multiple top-level forms | Evaluated sequentially in order | `mdl-session-load!` | Supported (sequential eval, per-form result; stops remaining forms on error) | Prior side effects preserved |
| Historical `FLOAD` loading | Ch. 11: loads files into current session | `mdl-session-load!` | Supported (`mdl-listener-load!`) | Reuses session context |
| `#lang mdl` module loading into session | IDE convenience (non-historical) | `#lang mdl` uses Racket module namespace | **Deferred / Unsupported** | Rejected explicitly (`unsupported`); never strip `#lang mdl` |
| Error recovery (reader/runtime) | Ch. 16: error caught, session remains valid | `exn:fail?` | Supported (error returned, session intact) | Side effects before error remain |
| Interruption | Ch. 21: interrupt active evaluation | Not exposed as host API | Supported (`break-thread` via `interrupt`) | Best-effort; reset/restart clears state if needed |
| Nested `LISTEN` / `FRAME` / `ERRET` / `REP` hook | Ch. 16/20: inspect/resume error frames | Not implemented | **Deferred (M6B+)** | Explicitly NOT claimed in M6A |
| Runtime `READ-TABLE` / `PARSE-TABLE` editor form detection | Ch. 17: reader macros alter syntax | Runtime `READ-TABLE` in core | **Deferred** (editor requires explicit selection when customized) | Runtime remains authoritative |
