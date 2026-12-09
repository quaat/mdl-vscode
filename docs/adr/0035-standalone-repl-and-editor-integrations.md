# ADR-0035: Standalone MDL REPL and Editor-Independent Listener Tooling

## Status
Proposed (feat/emacs-mdl-repl)

## Context
The persistent listener (ADR-0016, ADR-0017) was reachable only through the
VS Code extension. Other editors (GNU Emacs first) need the same session
without depending on the VS Code API, and without a second MDL implementation.
Form extraction and listener-input completeness lived in `packages/vscode-mdl`,
and `isIncompleteMdlInput` treated a stray closing delimiter (`>`) as
"incomplete", so a line-oriented REPL would wait forever.

## Decision
1. **`@mdl-tools/repl` (`packages/mdl-repl`, executable `mdl-repl`)**: a
   line-oriented REPL over `MdlListenerSession`, bundled into one file like
   `mdl-language-server`. It works on a TTY and over pipes (Emacs `comint`).
   All reading, compilation and evaluation stays in MDL-Racket; the runtime
   client's bounds, timeouts and process-tree handling are reused unchanged.
2. **Explicit input routing**: at the primary prompt a column-0 `:` line is a
   REPL command (`:help :load :eval :reset :interrupt :types :quit`); other
   text is MDL source. While an evaluation runs, lines are type-ahead
   delivered one per `waitingForInput` request; unconsumed lines become REPL
   input afterwards. Only the exact lines `:interrupt` and `:eof` are reserved
   while busy. `SIGINT` interrupts; `SIGTERM`/`SIGHUP`/EOF shut down.
3. **Machine interface**: `:eval <JSON string | {source, sourceName,
   startLine, startColumn, uri}>` carries exact multi-line editor source and
   the protocol's source descriptor. `mdl-repl --form-at/--form-before N`
   expose form extraction (Unicode code point offsets) to editors.
4. **Shared, editor-independent syntax helpers**: `extractCurrentForm`,
   `extractPrecedingForm`, `classifyListenerInput` and `isIncompleteMdlInput`
   move to `@mdl-tools/analysis` (`forms.ts`); `vscode-mdl/src/runtime/formExtractor.ts`
   re-exports them. Inputs that can never be completed by more text (stray or
   mismatched closers) are classified complete so MDL-Racket reports them;
   reader customization falls back to "complete" without prediction.
5. **`#lang mdl`**: module source is refused by the REPL (`UNSUPPORTED_MODE`)
   as the listener refuses module loads; modules run standalone (`racket FILE`).
6. **Emacs integration (`integrations/emacs/`)**: `mdl-mode` (MDL syntax:
   `;` comments the next object via `syntax-propertize`, `!\X` characters,
   conservative indentation) and `inferior-mdl-mode` (`comint` over
   `mdl-repl`, one session per `project.el` root). Optional Eglot uses the
   existing `mdl-language-server --stdio`. No Emacs-specific MDL semantics.
7. **Local installation** (`scripts/install-local.sh`) installs user-local
   wrappers with an absolute Node.js path and a marked, reversible init-file
   block; it never writes outside `$HOME`.

## Consequences
- The VS Code terminal no longer hangs on stray closing delimiters.
- Editors other than VS Code get the listener with the same protocol,
  bounds, and trust assumptions (local, single-user; not an OS sandbox).
- The `:interrupt`/`:eof` reservation means a program cannot read those two
  exact lines through the REPL.
