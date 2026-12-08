# MDL Language Support for Visual Studio Code

Syntax highlighting, bracket matching, code folding, on-type indentation,
object-aware commenting, snippets, and manual lookup for historical MDL
(`.mdl`, `.mud`) and modern MDL-Racket (`#lang mdl`).

## Features

- TextMate syntax highlighting for MDL reader constructs (`<...>`, `(...)`,
  `[...]`, `![...!]`, `!<...!>`, `{...}`, `!\c`, `!-` OBLIST trailers,
  `#DECL`, `%`/`%%`, multi-line strings, and `;` object comments).
- `#lang mdl` first-line detection.
- Object-aware commenting (`Ctrl+/` / `Cmd+/`) that toggles `;` on complete
  MDL objects rather than breaking multi-line forms.
- Alignment-based on-type indentation (preserving multi-line string contents).
- Code folding for multi-line containers, strings, and comments.
- Snippets and direct lookup in *The MDL Programming Language* manual.
- Workspace-aware Language Server (`mdl-language-server`): hover, completion, signature help, document/workspace symbols, definition/references, semantic tokens, and live diagnostics.
- Conservative, non-evaluating document and range formatting (`@mdl-tools/formatter`).
- Integrated MDL-Racket execution and testing (`MDL: Run Current File`, `MDL: Run Project`, `TestController`) in trusted workspaces.
- Persistent interactive MDL listener (`MDL: Start Listener`, `Evaluate Selection`, `Evaluate Current Form`, `Load File into Listener`, `Interrupt Evaluation`, `Reset Listener`, `Stop Listener`) in trusted workspaces.
- Native MDL source-level debugger (`type: "mdl"`): line breakpoints (with `FLOAD` pending-breakpoint resolution), `Continue` / `Step Over` / `Step Into` / `Step Out` / `Pause` / `Terminate`, call stack with historical source attribution, and side-effect-free bounded `Locals`, `Globals`, and `OBLISTs` inspection in trusted workspaces.

Syntax, diagnostics, navigation, and formatting work completely offline without requiring Racket or MDL-Racket; runtime execution, testing, the interactive listener, and native debugging require a trusted workspace and a local Racket / MDL-Racket installation (`mdl.runtime.racketPath`, `mdl.runtime.mdlRacketPath` in User/Machine settings).
