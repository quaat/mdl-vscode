# Example 07: Native MDL Source-Level Debugger

This example demonstrates source-level debugging of both `#lang mdl` programs and historical `FLOAD` multi-file projects using the `mdl` debug adapter (`0.7.0`).

## Files
- `rec.mdl`: `#lang mdl` recursive `SUM` function with global list `G-VAL` for testing line breakpoints, call stack inspection, Locals/Globals/OBLISTs scopes, and `stepIn`/`stepOver`/`stepOut`.
- `main.mud` & `lib.mud`: Historical `FLOAD` multi-file program for testing pending breakpoints across loaded files.
- `.vscode/launch.json`: Pre-configured launch configurations for both modes.

## Try It
1. Open `rec.mdl` and set a breakpoint on line 4 (`<COND (<L=? .N 0> 0)`).
2. Press **F5** (or select **Debug rec.mdl (#lang mdl)** in the Run & Debug view).
3. Inspect `Locals` (`N`), `Globals` (`G-VAL`), and `OBLISTs`, then step with `F11` (`Step Into`) or `F5` (`Continue`).
