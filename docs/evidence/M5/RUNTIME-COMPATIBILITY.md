# M5 Runtime Compatibility Matrix

- **Pinned `mdl_racket` (`sources.lock.json`)**: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`
- **Remote `quaat/mdl-racket` HEAD (`git ls-remote`)**: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` (matches pinned baseline)
- **Local sibling checkout (`/home/thomas/project/quaat/mdl-racket`)**: `c75c232cd2d05177ac9605525158b89eb42295c4` (local feature branch state; `sources.lock.json` kept unchanged)

## Compatibility Layers (Explicitly Distinguished)

1. **Runtime Executable Discovery (`resolveTrustedExecutable`)**: Resolves `racket` (or user-configured absolute `mdl.runtime.racketPath`) to an absolute, verified executable file (`X_OK` on POSIX, `.exe`/`.com` on Windows), ignoring `.`/relative `PATH` entries.
2. **Required Module Availability (`probeRuntime`)**: Bounded `30_000 ms` probe checking `racket --version` (`CS`/`BC` VM kind) and `(require (only-in mdl/lang/main) mdl/loader) (displayln 'mdl-ok)`. Availability of these modules does not by itself prove full Zork/game compatibility on untested Racket versions.
3. **Verified Runtime-Contract Compatibility**: End-to-end verification of `#lang mdl` execution, `mdl/loader` `FLOAD` session loading (`make-mdl-session` + `mdl-session-load!`), `__MDL_DIAG__` structured error JSON, `MDL-TEST-*` markers, and `mdl_websrv/src/hello_check.mdl`.

## Tested Configurations (`15ea620` + local)

| Platform | Racket Version / VM | `#lang mdl` Direct Execution | Historical `.mud` `FLOAD` (`mdl/loader`) | Notes |
| --- | --- | --- | --- | --- |
| Linux (`x86_64` local) | Racket `v9.3 [cs]` | `PASS` | `PASS` | `@mdl-tools/runtime` (21/21), 5 examples + failing suite (`verify-examples.mjs`), `mdl_websrv/src/hello_check.mdl`, VS Code `1.90.2` real-runtime commands. |
| Linux (`ubuntu-24.04` CI) | Racket `8.14 [cs]` | `PASS` | `PASS` | `real-runtime` CI job (`47401089411`) incl. `xvfb-run -a npm run test:integration` & `xvfb-run -a node scripts/smoke-vsix.mjs`. |
| Linux (`ubuntu-24.04` CI) | Racket `8.10 [bc]` | `PASS` | `PASS` | `real-runtime` CI job (`47401089411`) + `Differential Conformance` (`47401090326`). |
| Windows (`windows-2022` CI) | Racket `8.14 [cs]` | `PASS` | `PASS` | `real-runtime` CI job (`47401089411`); `taskkill.exe /PID <pid> /T /F` (`4000ms` timeout) + `process.kill` fallback. |
| macOS (`macos-15` CI) | Racket `8.14 [cs]` (`aarch64`) | `PASS` | `PASS` | `real-runtime` CI job (`47401089411`); POSIX `-pid` process-group termination. |

## Observed Runtime Interface Contracts

1. `probeRuntime` uses `(require (only-in mdl/lang/main) mdl/loader) (displayln 'mdl-ok)` because bare `(require mdl/lang/main)` overrides `#%top-interaction`.
2. `#lang mdl` (`mdl/lang/main.rkt`) does not bind `FLOAD`; historical `.mud` multi-file projects execute via `mdl/loader.rkt` with `workingDirectory` as the session root.
3. `mdl-reader:` errors include `<file>:<line>:<col>`; runtime errors (`mdl-div:`, `mdl-error:`, `mdl-eval:`) include `body of "<file>"` without line/column (`hasPosition: false`).
