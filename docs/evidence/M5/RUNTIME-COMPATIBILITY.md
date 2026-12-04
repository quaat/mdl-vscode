# M5 Runtime Compatibility Matrix

- **Pinned `mdl_racket`**: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` (`sources.lock.json`)
- **Workspace sibling `mdl-racket`**: `c75c232cd2d05177ac9605525158b89eb42295c4`

## Tested Configurations

| Platform | Racket Version / VM | `#lang mdl` Direct Execution | Historical `.mud` `FLOAD` (`mdl/loader`) | Notes |
| --- | --- | --- | --- | --- |
| Linux (`x86_64`) | Racket `v9.3 [cs]` | `PASS` | `PASS` | Verified locally across `@mdl-tools/runtime` unit + subprocess tests, 5 examples + failing suite (`verify-examples.mjs`), `mdl_websrv/src/hello_check.mdl`, and VS Code `1.90.2` real-runtime commands. |
| Linux (`ubuntu-24.04` CI) | Racket `8.14 [cs]` | Pending CI | Pending CI | `real-runtime` job runs `@mdl-tools/runtime`, `verify-examples.mjs`, `xvfb-run -a npm run test:integration`, and `xvfb-run -a node scripts/smoke-vsix.mjs`. |
| Linux (`ubuntu-24.04` CI) | Racket `8.10 [bc]` | Pending CI | Pending CI | `real-runtime` job runs `@mdl-tools/runtime` + `verify-examples.mjs` (plus `Differential Conformance` container). |
| Windows (`windows-2022` CI) | Racket `8.14 [cs]` | Pending CI | Pending CI | `real-runtime` job runs `@mdl-tools/runtime` + `verify-examples.mjs`; process-tree termination uses `${SystemRoot}\System32\taskkill.exe /PID <pid> /T /F` with `process.kill` fallback. |
| macOS (`macos-15` CI) | Racket `8.14 [cs]` (`aarch64`) | Pending CI | Pending CI | `real-runtime` job runs `@mdl-tools/runtime` + `verify-examples.mjs`; POSIX process-group termination (`process.kill(-pid, ...)`). |

## Observed Runtime Interface Notes

1. `probeRuntime` uses `(require (only-in mdl/lang/main) mdl/loader) (displayln 'mdl-ok)` because bare `(require mdl/lang/main)` overrides `#%top-interaction` with `mdl-top-interaction` and rejects subsequent `-e` expressions.
2. `#lang mdl` (`mdl/lang/main.rkt`) does not bind `FLOAD`; historical `.mud` multi-file projects execute via `mdl/loader.rkt` (`make-mdl-session` + `mdl-session-load!`).
3. `mdl-reader:` errors include `<file>:<line>:<col>`; runtime errors (`mdl-div:`, `mdl-error:`, `mdl-eval:`) include `body of "<file>"` without line/column (`hasPosition: false`).
