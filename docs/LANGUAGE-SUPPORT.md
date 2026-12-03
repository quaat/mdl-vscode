# Language Support Matrix (Phase 1)

This document describes what the `quaat.mdl-language` VS Code extension
supports in Phase 1, and its known limitations.

## Supported Features

| Feature | Status | Notes |
| --- | --- | --- |
| `.mdl` and `.mud` file association | Supported | Registered in `package.json` `contributes.languages` |
| `#lang mdl` first-line detection | Supported | `firstLine` regex + active reassignment for `racket`/`plaintext` when `mdl.detectLangLine` is `true` |
| TextMate syntax highlighting | Supported | Generated from `spec.ts`; covers numbers, strings, characters, atoms, escapes, `!-` trailers, `#type`, `%`/`%%`, `< > ( ) [ ] { } ![ !] !< !>`, `;` comments |
| Bracket matching & auto-closing | Supported | `()`, `[]`, `<>`, `{}`, and `"` (not in strings/comments; `'` is never auto-closed) |
| Code folding | Supported | Multi-line containers, multi-line strings, multi-line `;` comments, and consecutive comment lines |
| Basic on-type indentation | Supported | Aligns to innermost open container opener + length; preserves multi-line string contents (`mdl.indentation.style`: `align` \| `off`) |
| Object-aware commenting (`Ctrl+/` / `Cmd+/`) | Supported | Toggles `;` on maximal complete MDL objects on selected lines; refuses incomplete objects; skips string comments |
| Language snippets | Supported | `DEFINE`, `DEFINE` with `"AUX"`, `DEFMAC`, `COND`, `PROG`, `REPEAT`, `MAPF`, `MAPR`, `SETG`, `GDECL`, `#DECL`, `FUNCTION`, `NEWTYPE`, `BLOCK`/`ENDBLOCK` |
| Original MDL manual lookup | Supported | `mdl.openManual` and `mdl.lookUpInManual` via bundled Appendix 8 index |
| Offline operation (no Racket required) | Supported | Zero external runtime dependencies |

## Unsupported in Phase 1 (Planned for Phases 2–3)

- Hover documentation, completion, signature help, and semantic diagnostics (Phase 2).
- Document/workspace symbols, go-to-definition, references, `FLOAD` graph, and LSP server (Phase 3).
- Code formatting beyond on-type newline indentation (Phase 4).
- Executing MDL code or connecting to an MDL/Racket REPL.

## Known Limitations

1. **Multi-line `;` comment highlighting**: The TextMate grammar highlights a
   `;` comment's payload only when the payload begins on the same line as `;`
   (or via same-line prefix chains). A `;` followed by a newline before the
   commented object is tokenized correctly by the CST parser, but TextMate
   only scopes the `;` line.
2. **Auto-closing `"` after `!\`**: Typing `"` immediately after `!\`
   triggers VS Code's auto-closing `"` pair because `!\` is not yet tokenized
   as a complete `character` token until the character is typed.
3. **ITS versioned filenames**: Historical MIT/ITS files such as `act2.27` or
   `dung.56` have numeric extensions and are not matched automatically. Add a
   workspace setting:
   ```json
   "files.associations": {
     "**/zork/*.[0-9]*": "mdl"
   }
   ```
4. **`.mdl` extension conflicts**: Other extensions (e.g., Simulink) also
   claim `.mdl`. Users may need `files.associations` if both are installed.
5. **`.rkt` files with `#lang mdl`**: When `mdl.detectLangLine` is enabled
   (default `true`), opening a `.rkt` or `plaintext` file whose first line
   matches `^#lang\s+mdl(\s|$)` switches its language mode to `mdl`.
6. **Indentation requires `formatOnType`**: Alignment indentation runs on
   newline (`\n`) via VS Code's `editor.formatOnType`, which is enabled by
   default for `[mdl]` in `configurationDefaults`.
7. **No semantic analysis in Phase 1**: Unbound variables, dynamic bindings,
   and `#DECL` mismatches are not diagnosed in Phase 1.
