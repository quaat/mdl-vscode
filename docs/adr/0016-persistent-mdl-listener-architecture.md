# ADR-0016: Persistent MDL Listener Architecture

## Status
Accepted (M6A — `0.6.0`)

## Context
M5 implemented one-shot execution of `#lang mdl` modules and `FLOAD` scripts, while M6A requires a genuine persistent interactive MDL listener in VS Code that preserves historical MDL semantics (globals, `DEFINE`/`DEFMAC`, `ATOM` identity, `OBLIST`s, native `PRIN1`) without reimplementing an MDL interpreter in TypeScript.

## Decision
1. **Upstream-Backed Session**: Build `mdl/listener.rkt` directly on `mdl/loader.rkt`'s `mdl-session` (`current-mdl-globals`, `current-mdl-locals`, `current-mdl-atom-space`, `current-mdl-read-values`, `FLOAD`), reusing `mdl/parser.rkt`, `mdl/compiler.rkt`, and `mdl-prin1` (`mdl-value->prin1-string`).
2. **Separate from `#lang mdl` Module Semantics**: `#lang mdl` remains non-printing (`#218`), and loading `#lang mdl` files into the persistent listener session is explicitly refused (`unsupported`) rather than stripping `#lang mdl` and misrepresenting module namespace semantics.
3. **One Session Per Workspace Root**: Each workspace folder owns an isolated Racket subprocess; `MDL: Reset Listener` replaces the process intentionally (explicitly documented as distinct from historical `ERRET`).
4. **Native VS Code Pseudoterminal Frontend**: Use a dedicated listener `vscode.Pseudoterminal` (separate from `terminalPty.ts`'s one-shot execution terminal) plus editor commands (`Evaluate Selection`, `Evaluate Current Form`, `Load File into Listener`, `Interrupt`, `Reset`, `Stop`).
