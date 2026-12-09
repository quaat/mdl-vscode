# `@mdl-tools/repl` — `mdl-repl`

A standalone terminal REPL for MDL, backed by a persistent
[MDL-Racket](https://github.com/quaat/mdl-racket) listener. It does not depend
on VS Code or any editor; the Emacs integration (`integrations/emacs/`) runs it
under `comint`, and it works equally in a plain terminal or over pipes.

MDL-Racket remains the only MDL implementation: `mdl-repl` uses
`MdlListenerSession` from `@mdl-tools/runtime` (listener protocol v1.0 over
local stdio) and the shared MDL CST parser from `@mdl-tools/analysis` only to
decide whether typed input is a complete form.

## Install

From a checkout of this repository (Node.js ≥ 20, Racket with MDL-Racket):

```bash
npm ci && npm run build
scripts/install-local.sh --no-emacs     # installs ~/.local/bin/mdl-repl
```

or run it in place: `node packages/mdl-repl/dist/mdl-repl.js`.

MDL-Racket is found as the installed `mdl` Racket package
(`raco pkg install --link /path/to/mdl-racket`), or from a checkout with
`--mdl-racket-path DIR`. `mdl-repl --check` reports what was found.

## Usage

```text
$ mdl-repl
MDL Interactive Listener
; mdl-racket 0.1.1 on Racket 7.9 [bc]; session root: /home/me/zork
; Type :help for commands, :quit to exit.
MDL> <+ 20 22>
42
MDL> <SETG COUNTER 10>
10
MDL> <SETG COUNTER <+ ,COUNTER 1>>
11
MDL> <DEFINE SQUARE (N)
...      <* .N .N>>
#<FUNCTION>
MDL> <SQUARE 12>
144
MDL> :quit
```

Values are printed exactly as MDL-Racket's `PRIN1` produces them (for
example, `DEFINE` returns `#<FUNCTION>`). `--show-types` (or `:types on`)
appends each value's MDL type.

### Options

| Option | Meaning |
| :--- | :--- |
| `--root DIR` | Session root (default: current directory). `:load` and `FLOAD` resolve against it. |
| `--racket PATH` | Racket executable (default: `racket` on `PATH`, or `$MDL_REPL_RACKET`). |
| `--mdl-racket-path DIR` | MDL-Racket checkout passed with `-S` (default: installed package, or `$MDL_REPL_MDL_RACKET_PATH`). |
| `--show-types` | Print result types. |
| `--no-prompt`, `--no-banner` | Quieter output for scripted use. |
| `--check` | Probe Racket / MDL-Racket listener support and exit. |
| `--form-at N`, `--form-before N` | Editor helpers (see below). |
| `--help`, `--version` | |

### Commands

Commands are recognized only at the primary `MDL> ` prompt, starting in
column 0. To evaluate MDL text that begins with `:`, indent it.

| Command | Meaning |
| :--- | :--- |
| `:help` | Command help. |
| `:load FILE` | Load a historical (`FLOAD`-mode) file into the session. Relative to the session root; quote names with spaces as JSON (`:load "my file.mud"`). Files outside the root are refused. |
| `:eval JSON` | Evaluate exact source; see *Editor interface*. |
| `:reset` | Replace the session with a new, clean one (all globals are discarded). |
| `:interrupt` | Interrupt the running evaluation (same as Ctrl-C / `SIGINT`). |
| `:types [on\|off]` | Toggle result types. |
| `:quit` | Shut down the listener and exit (same as EOF / Ctrl-D). |

### Input rules

- An incomplete form (open bracket, string, or `CHARACTER`, or a trailing
  `;`, `'` or `%` still waiting for its object) continues at the `...  `
  prompt. Ctrl-C discards it. Stray or mismatched closing delimiters are sent
  to MDL-Racket immediately, which reports the reader error. When the input
  customizes `READ-TABLE`/`PARSE-TABLE`, every line is sent as typed
  (completeness cannot be predicted statically).
- Several forms on one line are evaluated in order; each value is printed.
- **While an evaluation runs**, typed lines are queued and delivered, one per
  request, to the MDL program when it asks for input (`READSTRING`, …). Lines
  it does not consume are processed as REPL input afterwards, as in a Unix
  terminal. Only a line that is exactly `:interrupt` or `:eof` is handled
  immediately (interrupt, or end-of-file for the program); sending those
  exact texts to a program is not supported.
- `#lang mdl` source is refused with `UNSUPPORTED_MODE`: modules are not
  listener source. Run them with `racket FILE`.
- Evaluating `<QUIT>` ends the REPL.

Signals: `SIGINT` interrupts (or discards an incomplete form at the prompt);
`SIGTERM`/`SIGHUP` shut the listener down and exit with 143/129. The listener
also exits by itself if `mdl-repl` dies (its stdin closes), so no listener
process is left behind.

### Editor interface

`:eval` takes a JSON string or object, so multi-line source travels on one
unambiguous line:

```text
:eval "<+ 1\n 2>"
:eval {"source":"<FOO 1>","sourceName":"/proj/a.mud","startLine":12,"startColumn":3}
```

`sourceName`, `startLine` and `startColumn` are forwarded as the listener
protocol's source descriptor, so diagnostics point at the editor buffer:

```text
** RUNTIME_ERROR (runtime): mdl-eval: unassigned or non-applicable MDL operator FOO
**   at /proj/a.mud:12:3
```

`mdl-repl --form-at N < file` and `--form-before N < file` print (as JSON) the
top-level form containing, or the complete object ending before, the 0-based
Unicode code point offset `N`, using the shared MDL CST parser. They refuse
(instead of guessing) when the file customizes the reader or the form has a
syntax error.

## Tests

```bash
npm run build
npm test --workspace=packages/mdl-repl              # unit + real listener
MDL_REQUIRE_LISTENER=1 MDL_RACKET_DIR=/path/to/mdl-racket npm run test:real-listener --workspace=packages/mdl-repl
```

The real-listener tests spawn `dist/mdl-repl.js` over pipes (as Emacs does)
and are skipped when no listener-capable MDL-Racket is available unless
`MDL_REQUIRE_LISTENER=1`.

## Limits

The runtime client's protections apply unchanged: 1 MiB requests, 4 MiB
frames, 16 queued evaluations, 1 MiB output per evaluation, 64 KiB per program
input line. `mdl-repl` itself limits one input to just under 1 MiB. Lines typed ahead
while an evaluation runs are queued; at 256 queued lines `mdl-repl` stops
reading standard input until the queue drains below 64 (so piped input of any
length is processed in order), and a hard cap of 131072 queued lines is
reported if ever reached. A prompt is printed only when the REPL is idle with
nothing queued, so a frontend can treat a prompt as "ready". A program-input
line over 64 KiB is reported (`INPUT_TOO_LARGE`) and not delivered. On a
terminal, Ctrl-D while a program runs ends that program's input (like
`:eof`); Ctrl-D at the prompt exits.
