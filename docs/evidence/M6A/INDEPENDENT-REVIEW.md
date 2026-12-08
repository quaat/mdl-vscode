# M6A Independent Adversarial Review

- **Reviewer**: Read-only `research` subagent (`M6A Independent Adversarial Reviewer`, conversation `14ccc760`)
- **Scope**: Upstream `quaat/mdl-racket` (`feat/m6a-listener` @ `4cf17e0`) and `quaat/mdl-vscode` (`m6a-interactive-listener`)

## Findings and Dispositions

| ID | Severity | Repo / File | Finding | Disposition |
| :--- | :--- | :--- | :--- | :--- |
| REV-01 | **High** | `mdl-racket` `mdl/listener-protocol.rkt` | `break-thread` during `write-frame!` could interrupt between header and payload write, desynchronizing `Content-Length` framing. | **FIXED** (`d53abe7`): wrapped `write-frame!` critical section in `(parameterize-break #f ...)`. |
| REV-02 | **Medium** | `mdl-racket` `mdl/listener.rkt` | `path-within-root?` used syntactic `simplify-path` without resolving symlinks before `lang-mdl-file?`. | **FIXED** (`d53abe7`): added `canonical-path` (`normalize-path`) before `path-within-root?` and added symlink-escape test in `tests/listener_test.rkt`. |
| REV-03 | **Medium** | `mdl-vscode` `listenerTerminal.ts` | Early `writeEmitter.fire` before VS Code calls `pty.open()` could drop initial evaluation banners/output. | **FIXED**: added `preOpenBuffer` in `ListenerTerminalController` flushed in `open()`, plus unit test in `listener.test.ts`. |
| REV-04 | **Low** | `mdl-racket` `mdl/listener-protocol.rkt` | `inputResponse` with `eof: true` permanently closes `pipe-out` for the session. | **DOCUMENTED**: matches single-session stdin EOF semantics; `MDL: Reset Listener` opens a fresh session. |
| REV-05 | **Low** | `mdl-racket` `mdl/listener-protocol.rkt` | Non-string `source`/`path` in `evaluate`/`load` crashed worker as `"interrupted"`. | **FIXED** (`d53abe7`): validated string params in `dispatch!`, returning `INVALID_PARAMS` + test in `tests/listener_protocol_test.rkt`. |
| REV-06 | **Low** | `mdl-vscode` `packages/mdl-runtime/src/listener.ts` | `doStart()` `.catch()` could overwrite `"stopped"` with `"failed"` if `dispose()` raced with `start()`. | **FIXED**: guarded `setState("failed")` with `if (!this.disposed)`. |

## M6A.4 Focused Review (`40bb497b`)

- **Reviewer**: Read-only `research` subagent (`M6A.4 Independent Reviewer`, conversation `40bb497b`)
- **Scope**: `quaat/mdl-racket#239` (`9f97803`) and `quaat/mdl-vscode#6` (`312ef26`)
- **Verdict**: **0 Critical, 0 High, 0 Medium**, 3 **Low** findings:
  1. `scripts/verify-examples.mjs` early-exit guard when `MDL_REQUIRE_LISTENER=1` is set without `MDL_CI_STRICT=1` — **FIXED** (`if (strict || requireListener)`).
  2. `mdl/listener.rkt` `%` read-eval errors surface as `stage: "reader"` without line/column — **DOCUMENTED** (low-severity historical reader boundary).
  3. `mdl/listener.rkt` `truncate-utf8-string` with `max-bytes <= 0` — **NOT REACHABLE** via `mdl/listener-protocol.rkt` (`MAX-RESULT-VALUE-BYTES = 262144`).
