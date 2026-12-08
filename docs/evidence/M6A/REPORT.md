# Milestone M5.2 & M6A Evidence Report (`0.6.0`)

- **Repository (`mdl-vscode`)**: `quaat/mdl-vscode`, branch `m6a-interactive-listener` (base `m5.2-stabilization` @ `9904aa2312a7c3f8b69ac3a3e97c715767b8e399`)
- **Upstream Runtime (`mdl-racket`)**: `quaat/mdl-racket`, PR [#239](https://github.com/quaat/mdl-racket/pull/239) (`feat/m6a-listener` @ `9f9780326ec2d1f46f76c1d7d7a38dd75e8236aa`, closing [#238](https://github.com/quaat/mdl-racket/issues/238))
- **Pinned `sources.lock.json` `mdl_racket` baseline**: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`

## Gate Summary

| Gate / Verification | Status | Details |
| :--- | :--- | :--- |
| M5.2 `v0.5.1` release recovery & script tests | `PASS` | Original 6 assets verified & uploaded; `test-publish-release.mjs` (11/11), `test-provenance.mjs`, `test-release-guards.mjs` exit 0 |
| M6A.1 `mdl-racket` listener & protocol tests | `PASS` | `TMPDIR=/tmp raco test tests/listener_test.rkt tests/listener_protocol_test.rkt` (8/8 passed); `PLTCOLLECTS=... make test-racket` (5793/5793 passed, exit 0) |
| M6A.1 `mdl/capabilities` CLI | `PASS` | `racket -S . -l mdl/capabilities` outputs `protocolVersions: ["1.0"]`, `persistentSession: true`, `interruptSupported: true`, `requestCorrelatedInput: true`, and `limits` |
| Version sync & monorepo build (`0.6.0`) | `PASS` | `node scripts/verify-release-version.mjs --check-sync` + `npm run build` exit 0 |
| Codebase security & typecheck lint | `PASS` | `npm run lint:codebase` exit 0 (`v0.6.0`, 9 packages typechecked, zero forbidden APIs or raw `any`) |
| Monorepo unit & live listener tests | `PASS` | `MDL_CI_STRICT=1 MDL_REQUIRE_LISTENER=1 MDL_RACKET_DIR=.../.cache/m6a-worktree npm test` exit 0 (all workspaces + 29 `vscode-mdl` + live `MdlListenerSession` / `MdlListenerManager` + grammar tests) |
| Examples & VSIX/tarball packaging | `PASS` | `MDL_CI_STRICT=1 MDL_REQUIRE_LISTENER=1 ... node scripts/verify-examples.mjs` exit 0; `npm run package` + `npm pack` + `node scripts/verify-package-contents.mjs` exit 0 (VSIX 13 entries, lint 4, lsp 4, fmt 5) |
| Independent adversarial review (both repos) | `PASS` | M6A.3 review (`14ccc760`) + M6A.4 stabilization (incremental reader, runtime validators, terminal callback rebinding, `requestCorrelatedInput`, limits, `MDL_REQUIRE_LISTENER=1` CI) |
| Local VS Code Electron `test:integration` & `smoke-vsix.mjs` | `BLOCKED` | Headless Linux environment has no X server (`$DISPLAY` unset) and no `xvfb-run`; Electron exited with `SIGSEGV`. Exercised in GitHub Actions `ci.yml` (`real-runtime` + `real-listener` with `xvfb-run`). |

## Explicit Scope Exclusions (ADR-0016)

- No Debug Adapter Protocol (DAP), breakpoints, stepping, or stack/frame inspection.
- No automatic workspace task execution or automatic Racket/MDL-Racket installation.
- No `#lang mdl` module loading into persistent listener sessions (`UNSUPPORTED_MODE`).
- No TypeScript MDL interpreter or source-rewriting evaluation.
