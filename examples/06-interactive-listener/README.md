# Example 06 — Interactive MDL Listener

This example demonstrates persistent interactive MDL development in VS Code (`0.6.0`).

## Walkthrough

1. Trust the workspace and run **MDL: Start Listener** (requires an `mdl-racket` runtime supporting `mdl/listener-protocol` v1.0).
2. Open `defs.mud` and run **MDL: Load File into Listener** (loads historical `FLOAD`-mode definitions into the active session).
3. Open `scratch.mud`, place the cursor inside `<SQUARE 7>` or `<SUM-TO 10>`, and run **MDL: Evaluate Current Form** (or select any expression and run **MDL: Evaluate Selection**).
4. Evaluate `<SETG COUNTER 1>` and then `<SETG COUNTER <+ ,COUNTER 1>>` repeatedly to observe persistent global state across evaluations.
5. Type expressions directly at the `MDL>` prompt in the **MDL Listener** terminal. Press `Ctrl+C` (or run **MDL: Interrupt Evaluation**) to interrupt a long-running loop, or run **MDL: Reset Listener** to start a fresh session.

## Emacs

The same walkthrough works in GNU Emacs with the `mdl-mode` integration
(`integrations/emacs/`): open `defs.mud` and press `C-c C-l` to load it into
the project's REPL, then place point inside a form in `scratch.mud` and press
`C-M-x` (or `C-x C-e` after a form). `C-c C-c` interrupts a running
evaluation and `C-c C-k` resets the session. The `mdl-repl` command-line REPL
offers the same session from any terminal (`mdl-repl`, then
`:load examples/06-interactive-listener/defs.mud`).
