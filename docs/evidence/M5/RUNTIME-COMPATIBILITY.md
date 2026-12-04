# M5 Runtime Compatibility Matrix

- **Pinned `mdl_racket`**: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` (`sources.lock.json`)
- **Workspace sibling `mdl-racket`**: `c75c232cd2d05177ac9605525158b89eb42295c4`

## Tested Configurations

| Platform | Racket Version / VM | `#lang mdl` Direct Execution | Historical `.mud` `FLOAD` (`mdl/loader`) | Notes |
| --- | --- | --- | --- | --- |
| Linux (`x86_64`) | Racket `v9.3 [cs]` | `PASS` | `PASS` | Verified locally across `@mdl-tools/runtime` tests, 5 examples (`verify-examples.mjs`), and `mdl_websrv/src/hello_check.mdl`. |
| Linux (`ubuntu-24.04` CI) | Racket `8.10 [bc]` | `PASS` (via CI) | `PASS` (via CI) | Verified in `Differential Conformance` workflow (`dump-ast.rkt` + `racket`). |
| Windows (`windows-2022` CI) | Not run in M5 CI | `NOT RUN` | `NOT RUN` | Process-tree termination uses `taskkill /PID <pid> /T /F`; mock adapter unit tests pass on Windows CI. |
| macOS (`macos-15` CI) | Not run in M5 CI | `NOT RUN` | `NOT RUN` | POSIX process-group termination (`process.kill(-pid, ...)`); mock adapter unit tests pass on macOS CI. |

## Observed Runtime Interface Notes

1. `probeRuntime` uses `(require (only-in mdl/lang/main) mdl/loader) (displayln 'mdl-ok)` because bare `(require mdl/lang/main)` overrides `#%top-interaction` with `mdl-top-interaction` and rejects subsequent `-e` expressions.
2. `#lang mdl` (`mdl/lang/main.rkt`) does not bind `FLOAD`; historical `.mud` multi-file projects execute via `mdl/loader.rkt` (`make-mdl-session` + `mdl-session-load!`).
3. `mdl-reader:` errors include `<file>:<line>:<col>`; runtime errors (`mdl-div:`, `mdl-error:`, `mdl-eval:`) include `body of "<file>"` without line/column (`hasPosition: false`).
