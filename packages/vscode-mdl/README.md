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

Works completely offline without requiring Racket or MDL-Racket.
