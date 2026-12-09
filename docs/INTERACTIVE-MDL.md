# Interactive MDL Listener (`0.6.0`)

MDL Language Support `0.6.0` introduces a persistent interactive MDL listener (`M6A`) backed by `mdl-racket` (`mdl/listener.rkt`, `mdl/listener-protocol.rkt`, `mdl/capabilities.rkt`).

## Requirements

- A trusted VS Code workspace (**Restricted Mode** refuses all listener startup, evaluation, loading, interrupt, and reset operations).
- Racket and an `mdl-racket` runtime providing `mdl/listener-protocol` v1.0 (verify with **MDL: Check Runtime Installation**). Older `mdl-racket` checkouts continue to support `Run Current File` / `Run Project`, and return an explicit compatibility diagnostic when starting the listener.

## Commands

| Command | Title | Purpose |
| :--- | :--- | :--- |
| `mdl.startListener` | `MDL: Start Listener` | Start (or focus) the workspace-isolated listener session and terminal. |
| `mdl.showListener` | `MDL: Show Listener` | Focus the listener terminal (starting if needed in trusted workspaces). |
| `mdl.evaluateSelection` | `MDL: Evaluate Selection` | Evaluate the selected MDL text in the active listener session. |
| `mdl.evaluateCurrentForm` | `MDL: Evaluate Current Form` | Extract the enclosing CST form at the cursor and evaluate it. |
| `mdl.loadFileIntoListener` | `MDL: Load File into Listener` | Load a saved historical `FLOAD`-mode `.mud`/`.mdl` file into the session. |
| `mdl.interruptEvaluation` | `MDL: Interrupt Evaluation` | Interrupt an in-flight evaluation (`Ctrl+C` in terminal). |
| `mdl.resetListener` | `MDL: Reset Listener` | Shut down and restart a clean listener session for the workspace root. |
| `mdl.stopListener` | `MDL: Stop Listener` | Shut down the listener session while preserving the terminal transcript. |

## Historical `FLOAD` vs `#lang mdl`

- **Historical `FLOAD` files** (`.mud` / `.mdl` without `#lang mdl`) can be loaded directly with `mdl.loadFileIntoListener` and share persistent globals, atoms, and functions with interactive evaluations.
- **`#lang mdl` modules** cannot be loaded into a persistent session (`UNSUPPORTED_MODE`), matching `mdl-racket`'s module boundary (`#%top-interaction` refusal). Use **MDL: Run Current File** for `#lang mdl` modules, or evaluate individual forms/selections inside the listener.
- **Custom `READ-TABLE` / `PARSE-TABLE`**: `mdl.evaluateCurrentForm` conservatively refuses to guess form boundaries in files that customize the reader; select the exact text and use `mdl.evaluateSelection` instead.

## Architecture & Security

- **One session per workspace root**: Each workspace folder gets an isolated `MdlListenerSession` subprocess (`shell: false`, sanitized environment, no network sockets).
- **Framed local stdio**: Communication uses `Content-Length` UTF-8 JSON framing over stdio (`docs/LISTENER-PROTOCOL.md`) with bounded request (1 MiB), frame (4 MiB), queue (16), and per-eval output (1 MiB) limits.
- **No TypeScript interpreter**: All parsing, compilation, and evaluation are performed by `mdl-racket`.

## Using the Listener Outside VS Code

The listener tooling does not depend on VS Code:

- **`mdl-repl`** (`packages/mdl-repl`, [README](../packages/mdl-repl/README.md)) is a standalone terminal REPL over the same `MdlListenerSession` and protocol (persistent session, multi-line input, `:load`, `:reset`, `:interrupt`, program input, `:eval` for editors). It works on a TTY and over pipes.
- **GNU Emacs** (`integrations/emacs`, [README](../integrations/emacs/README.md)) provides `mdl-mode` and a `comint`-based REPL (`M-x mdl-repl`, `C-M-x`, `C-x C-e`, `C-c C-r`, `C-c C-l`, `C-c C-c`, `C-c C-k`) with one listener per project, plus optional Eglot integration with `mdl-language-server --stdio`.
- `scripts/install-local.sh` installs both user-locally (see ADR-0035).

Form extraction and input-completeness checks used by all frontends live in `@mdl-tools/analysis` (`forms.ts`). Unlike earlier versions, input that contains a stray or mismatched closing delimiter is sent to MDL-Racket (which reports the reader error) instead of waiting for more input.
