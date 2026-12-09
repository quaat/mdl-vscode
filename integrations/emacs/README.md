# MDL for GNU Emacs

`mdl-mode` (editing) and `inferior-mdl-mode` (interactive REPL) for MDL. The
REPL runs the standalone [`mdl-repl`](../../packages/mdl-repl/README.md) CLI,
which drives a persistent MDL-Racket listener; Emacs never interprets MDL
itself. Optional language features (diagnostics, hover, completion,
definitions, references, symbols, formatting) come from the existing
`mdl-language-server` through Eglot.

Requires Emacs ≥ 27.1, Node.js ≥ 20, and Racket with MDL-Racket providing
`mdl/listener-protocol` (check with `mdl-repl --check`). Nothing here depends on
VS Code. Tested with Emacs 27.1 and 29.3 (CI: Ubuntu 24.04 `emacs-nox`); the
package also byte-compiles without warnings on Emacs 30.

## Install

```bash
cd mdl-vscode
npm ci
scripts/install-local.sh            # builds, installs, configures Emacs
```

The script is idempotent; rerun it after `git pull`. It:

1. builds `mdl-repl` and `mdl-language-server` (single-file bundles);
2. copies them to `~/.local/share/mdl-tools/lib/` and writes wrappers
   `~/.local/bin/mdl-repl` and `~/.local/bin/mdl-language-server` that use an
   absolute Node.js path (so graphical Emacs sessions do not depend on the
   shell's `PATH`);
3. copies and byte-compiles `mdl-mode.el` and `inferior-mdl-mode.el` into
   `~/.local/share/mdl-tools/emacs/` and generates `mdl-autoloads.el`;
4. backs up your init file before every change it makes (as
   `<init>.mdl-tools-backup-<timestamp>`; a rerun that changes nothing makes
   no backup) and appends one marked block (replacing an earlier one):

   ```elisp
   ;; >>> mdl-tools (managed by mdl-vscode scripts/install-local.sh) >>>
   (let ((mdl-tools-dir "~/.local/share/mdl-tools/emacs"))
     (when (file-directory-p mdl-tools-dir)
       (add-to-list 'load-path mdl-tools-dir)
       (setq mdl-repl-program "~/.local/bin/mdl-repl"
             mdl-language-server-program "~/.local/bin/mdl-language-server"
             mdl-eglot-auto-start t)
       (load "mdl-autoloads" t t)))
   ;; <<< mdl-tools <<<
   ```

   (with absolute paths). The init file is found in Emacs' own order
   (`~/.emacs`, `~/.emacs.el`, `~/.emacs.d/init.el`, `~/.config/emacs/init.el`);
   pass `--init-file` to choose, or `--no-init` to skip. For Doom Emacs and
   Spacemacs the block is printed for you to add to your private config;
5. verifies that the init file loads in a fresh Emacs and provides
   `M-x mdl-repl`.

Options: `--node PATH`, `--racket PATH`, `--mdl-racket-path DIR` (use an
MDL-Racket checkout instead of the installed `mdl` package), `--data-dir DIR`
(install into `DIR/mdl-tools`; a non-empty directory the installer did not
create is refused), `--bin-dir`, `--no-emacs`, `--skip-build`. Paths containing
`"`, `$`, `` ` ``, `\` or a newline are refused. If the marked init-file block
was edited so that its begin/end markers are missing or repeated, the
installer stops without changing the file. Batch-mode output of the
byte-compilation and init-file check is kept in
`~/.local/share/mdl-tools/install-verify.log`. Without the installer, add this
directory to `load-path` and `(require 'mdl-mode)`; set `mdl-repl-program` if
`mdl-repl` is not on `exec-path`.

### Update

```bash
git pull && npm ci && scripts/install-local.sh
```

### Uninstall

```bash
scripts/install-local.sh --uninstall
```

removes the wrappers, the files the installer created under
`~/.local/share/mdl-tools`, and the marked init-file block (after backing the
init file up again). To restore the exact original
configuration, copy back the first `<init>.mdl-tools-backup-*` file.

## Usage

`M-x mdl-repl` (alias `run-mdl`) starts or switches to the REPL of the current
project. `.mud` and `.mdl` files and files starting with `#lang mdl` open in
`mdl-mode`.

| Key (in `mdl-mode`) | Command | Action |
| :--- | :--- | :--- |
| `C-c C-z` | `mdl-repl` | Start or switch to the project REPL |
| `C-M-x` | `mdl-eval-defun` | Evaluate the top-level form at point |
| `C-x C-e`, `C-c C-e` | `mdl-eval-last-form` | Evaluate the object before point (may be nested) |
| `C-c C-r` | `mdl-eval-region` | Evaluate the region exactly as selected |
| `C-c C-b` | `mdl-eval-buffer` | Evaluate the buffer (historical source only) |
| `C-c C-l` | `mdl-load-file` | Load the (saved) file into the REPL, like `FLOAD` |
| `C-c C-x` | `mdl-run-file` | Run a `#lang mdl` module standalone |
| `C-c C-c` | `mdl-interrupt` | Interrupt the running evaluation |
| `C-c C-k` | `mdl-reset-repl` | Replace the session with a clean one |
| `C-c C-q` | `mdl-stop-repl` | Shut the listener down (keeps the transcript) |

In the REPL buffer, type forms at `MDL> `; incomplete forms continue at
`...  `. `C-c C-c` interrupts (or discards an incomplete form), `C-c C-d`
sends end-of-file to a program waiting for input, `C-c C-l`/`C-c C-k`/`C-c C-q`
load, reset and stop. REPL commands (`:help`, `:load`, `:reset`, `:quit`, …)
work as in the terminal. Error locations (`**   at FILE:LINE:COL`) are
clickable (`compilation-shell-minor-mode`).

How it works:

- Top-level and preceding forms are found with the shared MDL CST parser
  (`mdl-repl --form-at/--form-before`), not with Emacs Lisp sexp rules. In
  files that customize `READ-TABLE`/`PARSE-TABLE`, or around syntax errors,
  these commands refuse; select the text and use `C-c C-r`.
- Code is sent with `:eval {"source": …, "sourceName": FILE, "startLine": …,
  "startColumn": …}`, so multi-line text arrives verbatim and diagnostics refer
  to the source buffer. The source is echoed in the REPL buffer.
- Editor commands are refused while the REPL is evaluating or waiting for
  program input (anything you type then goes to the program) and while it
  holds an incomplete form; interrupt with `C-c C-c` first.

### Project sessions

Each project has its own listener process and buffer (`*mdl: NAME*`). The
project is `project.el`'s (e.g. the Git root), falling back to the file's
directory; override it with the directory-local variable
`mdl-repl-project-root`, or `C-u M-x mdl-repl` to pick a root. The listener
runs in that directory, so `:load`, `mdl-load-file` and MDL `FLOAD` resolve
relative paths there; files outside the root cannot be loaded.

### Historical files vs `#lang mdl` modules

Historical (`FLOAD`-mode) source shares the persistent session: definitions
from `mdl-load-file`, `C-M-x` and typed input all see each other.
`#lang mdl` modules have module semantics and cannot be loaded into a
persistent listener (MDL-Racket refuses with `UNSUPPORTED_MODE`; `mdl-eval-buffer`
and `mdl-load-file` refuse up front). Run them with `C-c C-x`
(`mdl-run-file`, i.e. `racket FILE` in a comint buffer that accepts program
input). Individual forms of a module can still be evaluated with `C-M-x`,
`C-x C-e` or `C-c C-r`, in the historical listener session.

### Editing

- `;` comments out the next MDL object (`;"text"`, `;<FORM>`), not the rest of
  the line; highlighting and sexp motion follow that rule. `M-;` inserts
  `;"…"`; `comment-region` wraps a region in `;"…"` and refuses regions
  containing `"` or `\`.
- `!\X` CHARACTER literals, `\` escapes and strings never break bracket
  matching.
- `.X` (local) and `,X` (global) references, definitions (`DEFINE`, `DEFMAC`,
  `SETG`), special forms, `#TYPE` prefixes, segments (`!<`, `!.`) and `%`
  read-time evaluation are highlighted.
- Indentation is conservative: bodies of `DEFINE`, `PROG`, `REPEAT`, … are
  indented by `mdl-indent-offset`, other arguments align with the first
  argument, and lines that start inside a string or comment are never changed.

### Language server (optional)

If Eglot is installed, `mdl-eglot-auto-start` (enabled by the installer) runs
`mdl-language-server --stdio` in `mdl-mode` buffers. When Eglot or the server
is missing, nothing happens. Eglot is built into Emacs 29+; on Emacs 27/28
install it from GNU ELPA (`M-x package-install RET eglot`). Note that this
also installs newer `project`, `xref`, `flymake` and `eldoc` packages, which
replace the built-in versions.

## Troubleshooting

- `mdl-repl --check` reports the Racket and MDL-Racket it found.
  `MDL_PACKAGE_MISSING`: install MDL-Racket (`raco pkg install --link
  /path/to/mdl-racket`) or reinstall with `--mdl-racket-path`.
  `listener: NOT SUPPORTED`: update MDL-Racket.
- "Cannot find `mdl-repl`": rerun the installer or set `mdl-repl-program`.
- The REPL buffer shows `--- mdl-repl exited abnormally`: read the message
  above it; `M-x mdl-repl` starts a new process.
- "The MDL REPL is busy": an evaluation is running or a program waits for
  input; type the input or press `C-c C-c`.
- After a crash or `MAX` limit the session may end; `C-c C-k` starts a new one.

## Known limitations

- Values print as MDL-Racket's `PRIN1` prints them, including its current
  limits (`#<FORM>`, `#<STRING>` for non-ASCII strings, ADR-0050).
- Completeness of typed input is predicted statically with the shared parser;
  after the session's reader is customized, use `C-c C-r` or `:eval` for
  multi-line input. Where the shared parser and MDL-Racket's reader are known
  to differ, a line can wait for more input although MDL-Racket would
  already report an error: a lone `.` (divergence D-03: the parser reads
  `. X` as `.X`) and a `#TYPE` without its object (D-02). Type the next
  object, or press `C-c C-c` in the REPL buffer to discard the incomplete
  input.
- Very large single inputs (hundreds of kilobytes) are re-parsed once per
  typed line while incomplete; send big files with `C-c C-l` instead.
- `:interrupt` and `:eof` typed while a program runs are REPL controls, not
  program input.
- Interrupts depend on MDL-Racket's `break-thread`; a primitive that never
  checks for breaks cannot be interrupted, and a control timeout ends the
  session (restart with `C-c C-k`).
- Graphical-frame behavior was verified with a daemon/`emacsclient` session and
  batch tests, not by driving a GUI window.

## Tests

```bash
npm run build                      # at the repository root
make -C integrations/emacs test    # byte-compile, offline + live ERT, Eglot (skipped if absent)
```

`MDL_RACKET_DIR` selects an MDL-Racket checkout, `MDL_REQUIRE_LISTENER=1` turns
skips into failures, and `EMACS_PACKAGE_DIR` points the Eglot test at an ELPA
directory containing Eglot.
