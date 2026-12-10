# Changelog

## Unreleased — M7.0–M7.2.1 Native MDL Testing Runtime, Shared Orchestration & `mdl-test` CLI

- **Shared native-testing orchestration (`@mdl-tools/runtime`, `ADR-0026`–`ADR-0034`)**: Added `nativeTestProtocol.ts` (strict `1.0` framed stdio validator, bounded timeouts `1..3_600_000` ms, race-safe bounded process-tree cleanup), `nativeTestPlan.ts` (workspace-qualified identities, `DiscoveryCompleteness`, runtime `registrationIndex` verification, halt-on-cleanup-failure), and `testService.ts` (`loadTestProject`, `discoverProjectTestFiles`, `listProjectTests`, `runProjectTests` reusing `@mdl-tools/workspace` `fsPolicy` and eliminating legacy whole-file false-pass paths).
- **Standalone `@mdl-tools/test` CLI (`packages/mdl-test`, `mdl-test`)**: Added `mdl-test` supporting `--list` (`static` / `runtime`), `--framework native|legacy`, `--file`, `--name`, `--exclude`, `--filter`, `--reporter console|json|junit`, `--output`, `SIGINT`/`SIGTERM` cancellation, fail-closed incomplete discovery (`--allow-empty` never overrides), and ADR-0034 exit codes (`0`/`1`/`2`/`3`).
- **Release & JUnit verification**: Added `scripts/verify-junit-consumer.mjs` (Python XML 1.0 ElementTree consumer validation), 7-artifact release inventory checks (`mdl-tools-test-<ver>.tgz`), and `real-testing` + `combined-latest-runtime` CI gates.

## Unreleased — Standalone MDL REPL and GNU Emacs Integration

- **`@mdl-tools/repl` (`packages/mdl-repl`, `mdl-repl`, `ADR-0035`)**: standalone terminal REPL over `MdlListenerSession` with multi-line input, `:help`/`:load`/`:eval`/`:reset`/`:interrupt`/`:types`/`:quit`, type-ahead program input, `SIGINT` interruption, clean shutdown on EOF/`SIGTERM`/`SIGHUP`, `#lang mdl` refusal, and `--form-at`/`--form-before` editor helpers. Unit tests and real-subprocess listener tests (including orphan-process checks).
- **Shared form helpers**: `extractCurrentForm`, new `extractPrecedingForm`, new `classifyListenerInput`, and `isIncompleteMdlInput` moved to `@mdl-tools/analysis`; `vscode-mdl` re-exports them. Fixed: stray/mismatched closing delimiters no longer leave the listener terminal waiting for more input.
- **GNU Emacs integration (`integrations/emacs`)**: `mdl-mode` (MDL `;` object comments, CHARACTER literals, highlighting, conservative indentation), `inferior-mdl-mode` (`comint`, per-project sessions, `mdl-eval-*`, `mdl-load-file`, `mdl-run-file`, interrupt/reset/stop), optional Eglot with `mdl-language-server`, ERT tests (offline, real listener, Eglot), and a headless CI job.
- **`scripts/install-local.sh`**: idempotent user-local installer/uninstaller for `mdl-repl`, `mdl-language-server`, and the Emacs package (init file backed up; marked, removable block).
- **Example 06**: header rewritten as a real MDL comment (`;` comments only the next object), and Emacs walkthrough added.

## 0.7.0 (Unreleased) — M6B Native MDL Source-Level Debugger

- **Native MDL Debugger (`M6B`, `ADR-0018`–`ADR-0025`)**:
  - Added `@mdl-tools/runtime` debug protocol client (`MdlDebugClient` in `debugProtocol.ts`) spawning `racket [-S <dir>] -l mdl/debug-protocol` with `shell: false`.
  - Added `@mdl-tools/debug-adapter` (`packages/mdl-debug-adapter`, shipped in `0.7.0` only inside the VSIX as `dist/debugAdapter.js` — no standalone npm tarball) implementing DAP over `Content-Length` stdio framing (`initialize`, `launch` for `lang-mdl` and `fload-loader`, `setBreakpoints`, `configurationDone`, `threads`, `stackTrace`, `scopes` (`Locals`, `Globals`, `OBLISTs`), bounded side-effect-free `variables`, `continue`, `next`, `stepIn`, `stepOut`, `pause`, `disconnect`, `terminate`).
  - Integrated `mdl` debugger into `packages/vscode-mdl` (`dist/debugAdapter.js`, `MdlDebugConfigurationProvider`, `MdlDebugAdapterDescriptorFactory`) enforcing Workspace Trust (`Restricted Mode` refusal), user-scoped executable resolution, and saved-source checks.
  - Added [examples/07-debugger](examples/07-debugger/README.md) and [docs/DEBUGGING-MDL.md](docs/DEBUGGING-MDL.md).

## 0.6.0 (Unreleased) — M5.2 Stabilization & M6A Interactive MDL Listener

- **Persistent Interactive MDL Listener (`M6A`, `ADR-0016`, `ADR-0017`)**:
  - Added `@mdl-tools/runtime` framed stdio listener transport (`protocol.ts`), session lifecycle state machine (`MdlListenerSession` with `evalInFlight`-aware interrupt, bounded queue, and 1 MiB output cap), multi-root session isolation (`MdlListenerManager`), and `mdl/capabilities` probing (`probeRuntime`).
  - Added VS Code interactive listener frontend (`listenerFrontend.ts`, `listenerTerminal.ts`, `formExtractor.ts`) with 8 commands: `MDL: Start Listener`, `MDL: Show Listener`, `MDL: Evaluate Selection`, `MDL: Evaluate Current Form`, `MDL: Load File into Listener`, `MDL: Interrupt Evaluation`, `MDL: Reset Listener`, and `MDL: Stop Listener`.
  - Enforced Workspace Trust (`Restricted Mode` refusal), local `file:` root confinement, conservative CST form extraction (refusing `READ-TABLE`/`PARSE-TABLE` customization), and `#lang mdl` `UNSUPPORTED_MODE` handling in persistent sessions.
  - Added [examples/06-interactive-listener](examples/06-interactive-listener/README.md) and [docs/INTERACTIVE-MDL.md](docs/INTERACTIVE-MDL.md).
- **M5.2 Stabilization**:
  - Recovered `v0.5.1` release assets, extracted testable `scripts/lib/publish-release.mjs` (11 test scenarios), added `schemaVersion: 1` + strict inventory checks to `scripts/generate-provenance.mjs`, fixed `mdl.runProject` dirty-document save ordering, and added split-CRLF + terminal object-identity tests.

## 0.5.1 (2026-12-05) — Terminal Output Retention Bug Fix

- **Preserve MDL Execution Terminal Output**: Fixed `runInTerminal` (`packages/vscode-mdl/src/runtime/terminal.ts`, `terminalPty.ts`) so the integrated terminal remains open after subprocess completion or runtime launch failures, preserving stdout, stderr, execution summary, and manual-close guidance without blocking command resolution. Completed terminals ignore further keyboard input and dispose emitters cleanly on manual close; closing an active terminal still cancels its subprocess.
- **Documentation**: Clarified terminal retention and `#lang mdl` explicit output requirements (`PRIN1`, `PRINC`, `PRINT`, `CRLF`) in [docs/RUNNING-MDL.md](docs/RUNNING-MDL.md).

## 0.5.0 (2026-12-04) — M5 Integrated MDL-Racket Developer Experience

- **`@mdl-tools/runtime` (`packages/mdl-runtime`, `ADR-0014`, `ADR-0015`)**: Added host-side MDL-Racket runtime adapter with bounded capability probing (`probeRuntime`), `#lang mdl` and historical `FLOAD` (`mdl/loader`) execution without shell interpolation (`MdlRuntimeRunner`), process-tree cancellation, bounded output buffers, structured runtime diagnostic translation (`parseRuntimeDiagnostics` without fabricating missing positions), and static test discovery + bounded test execution (`discoverTestsStatic`, `runMdlTests`).
- **Workspace Trust & Security (`ADR-0014`)**: Declared `untrustedWorkspaces.supported: "limited"` with `restrictedConfigurations` for `mdl.runtime.racketPath` / `mdl.runtime.mdlRacketPath`; gated all execution, runtime probing, tasks, and tests on `vscode.workspace.isTrusted` + local `file:` scheme; rejected executable overrides, path traversal, and loader-hijacking `env` keys in `mdl.project.json` `execution`.
- **VS Code Execution, Diagnostics & Testing**: Added `MDL: Check Runtime Installation`, `MDL: Run Current File`, `MDL: Run Project`, `MDL: Stop Execution`, `MDL: Create Project`, interactive `Pseudoterminal` I/O, dedicated `mdl-runtime` `DiagnosticCollection`, and `TestController` (`mdl-tests`). (Automatic workspace `TaskProvider` was intentionally removed so untrusted/folder-open tasks cannot trigger execution.)
- **Examples, Feasibility & Docs**: Added 5 verified examples under `examples/` + `mdl_websrv/src/hello_check.mdl` check (`scripts/verify-examples.mjs`), `docs/RUNNING-MDL.md`, `docs/TESTING-MDL.md`, `docs/M6-DEBUGGER-FEASIBILITY.md`, and `docs/proposals/mdl-racket-runtime-contract.md`.

## 0.4.0 (2026-12-04) — M4 Conservative MDL Formatter

- **`@mdl-tools/formatter` (`ADR-0013`)**: Added conservative, non-evaluating formatter built on `@mdl-tools/syntax` (`formatDocument`, `formatRange`, `validateFormatterConfig`), normalizing leading indentation and trailing line whitespace outside protected spans while preserving comments, strings, character literals (including EOL `!\ `), escapes, OBLIST trailers, CRLF/LF, UTF-8 BOM, and final newlines byte-for-byte.
- **Safety & abstention guarantees**: Abstains on syntax/incomplete errors, `tooLarge` (pre-parse UTF-8 byte cap clamped to `HARD_MAX_FILE_SIZE`), `READ-TABLE`/`PARSE-TABLE` customization (`SET`/`SETG`/`BIND`/`PROG`/`REPEAT`/`PUT`), layout-sensitive `%`/`%%` read-time evaluation (`MDL-FMT-READ-EVAL`), and `mdl-racket` reader incompatibilities (`MDL-FMT-RACKET-UNSUPPORTED`). Post-edit validation enforces 1-to-1 non-trivia token equality, byte-exact comments, CST structural equality, `toRacketAst` equivalence, and idempotence.
- **`mdl-fmt` standalone CLI**: Added `mdl-fmt` (`--check`, atomic `--write` with `O_NOFOLLOW`/`O_NONBLOCK` + pre-rename identity verification, `--diff`, `--stdin`, `--strict`, `--indent-size`, `--use-tabs`/`--no-tabs`, `mdl.project.json` discovery and project-relative globs).
- **LSP & VS Code integration**: Added optional `format` (`indentSize`, `useTabs`) to `mdl.project.json` schema, `textDocument/formatting` & `textDocument/rangeFormatting` to `@mdl-tools/language-server` (with longest-root config resolution), and `mdl.format.indentSize` / `mdl.format.useTabs` settings to `quaat.mdl-language` (without enabling `editor.formatOnSave` by default).
- **Corpus conformance & release gates**: Added `scripts/verify-formatter-corpus.mjs` (91.7% corpus coverage, 68/68 Racket `dump-ast.rkt` AST pairs with 0 mismatches), `scripts/bench-m4.mjs`, `scripts/smoke-fmt-pkg.mjs`, and `mdl-tools-formatter-<ver>.tgz` release verification.

## 0.3.1 (2026-12-04) — M3.1 Production Stabilization

- **Unified filesystem admission & safe globs (`@mdl-tools/workspace`)**: Added `fsPolicy.ts` (canonical containment, per-segment `lstatSync` before `realpathSync`, `O_NOFOLLOW`/`O_NONBLOCK` + `fstatSync`, pre-allocation byte limits, fatal UTF-8 decoding, `HARD_MAX_CONFIG_BYTES`, `HARD_MAX_DIR_ENTRIES`) and `glob.ts` (linear-time non-backtracking DP glob matcher). Fixed `indexRoot` stale disk entry pruning, monotonic `scanGeneration` cancellation for `indexRootAsync`, reverse `FLOAD` dependency tracking, and modern `FLOAD` paths with spaces.
- **Shared configuration & CLI/LSP parity**: Added `validatePartialConfig` and `MDL-WSP-001`/`002`/`003` to `KNOWN_RULE_IDS`; contributed `schemas/mdl.project.schema.json`; added explicit-only `middleware.workspace.configuration` in VS Code client so implicit defaults never override `mdl.project.json`; added per-root configuration pulls and `MDL-WSP-003` diagnostics in `mdl-language-server`; added `mdl.project.json` auto-discovery and `--no-project` to `mdl-lint` using the shared admission and glob policy.
- **Semantic & navigation correctness**: Added `trailerStartOffset` on `AtomToken`; fixed `GDECL`/`MANIFEST` declarations (`isManifest`); enforced local vs global isolation in `findDefinitions`/`findReferences`; fixed mutable globals not being marked `readonly`; fixed mid-token/trailer/case-sensitive completions and ambiguous hover signatures; added `mdl.inspectCandidates` LSP command and iterative bounded `DocumentSymbol`.
- **Reliability, VS Code & release pipeline**: Added LSP `didChangeContent` debouncing with on-demand flush, `onDidChangeWatchedFiles` coalescing, `onShutdown` cleanup, `virtualWorkspaces: "limited"`, watcher disposal, OutputChannel + startup error notification, `scripts/lint-codebase.mjs`, `scripts/verify-release-version.mjs`, `scripts/verify-package-contents.mjs`, `.github/workflows/release.yml`, and [docs/INSTALL.md](docs/INSTALL.md).

## 0.3.0 (2026-12-03) — M2.1 Semantic Stabilization & M3 Language Server

### M2.1 — Semantic Stabilization
- **Case-sensitive semantic resolution**: Removed automatic `.toUpperCase()` normalization from `@mdl-tools/registry` (`getSubroutine`/`getType`) and `@mdl-tools/analysis` special-form dispatch, `READ-TABLE`/`PARSE-TABLE`, and `#DECL` checks. Added separate `findSubroutinesCaseInsensitive`/`findTypesCaseInsensitive` helpers for documentation search.
- **Conservative arity & applicability**: Downgraded `MDL-SEM-004` and `MDL-SEM-005` to `warning` (`certainty: "likely"`), suppressing `MDL-SEM-004` on rebound names, unverified arity, `SEGMENT` splices, or `readerUncertain`, and suppressing `MDL-SEM-005` when `APPLYTYPE`/`EVALTYPE` customization is present.
- **Explicit evaluation contexts**: Replaced `quoted: boolean` with `EvalContext` (`evaluated`, `quoted-data`, `param-spec`, `decl-syntax`, `function-body`, `fsubr-arg`, `macro-body`, `read-time`, `unknown`) and exported `DocumentIndex`.
- **Registry v2**: Audited Appendix 2 `FSUBR` classification (`STACKFORM` is `FSUBR`; `GO` and `MANIFEST` are `SUBR`s), added `metadataVerification` & `arityVerification`, and curated descriptions + parseable examples for 50 core primitives.
- **Prototype-safe keys & strict `@mdl-tools/lint` contract**: Used `Map`/`hasOwnProperty` for all source-derived keys (`constructor`, `toString`, `__proto__`, `hasOwnProperty`), added `KNOWN_RULE_IDS` validation, implemented `--strict`, `--max-file-size`, `--quiet`, `--allow-empty`, `--max-files`, `--max-total-bytes`, `--max-diagnostics`, fatal UTF-8 decoding, `package.json`-sourced `--version`, and SARIF `tool.driver.rules`.

### M3 — Workspace Intelligence & Language Server (`@mdl-tools/workspace`, `@mdl-tools/language-server`)
- **`@mdl-tools/workspace`**: Multi-root workspace index, validated `mdl.project.json` schema (`defaults < mdl.project.json < editor < CLI`), incremental per-document invalidation, binding-candidate definition/reference resolution, and static `FLOAD` dependency resolver with canonical symlink/junction containment checks.
- **`@mdl-tools/language-server`**: Standalone stdio LSP server (`utf-16` positions, `hover`, `completion` with prefix-preserving `textEdit`, `signatureHelp`, `documentSymbol`, `workspace/symbol`, `definition`, `references`, `documentHighlight`, `semanticTokens/full`, `publishDiagnostics` with stale-version suppression).
- **`quaat.mdl-language` VS Code extension**: Migrated semantic providers to `vscode-languageclient` launching only the bundled `dist/server.js`, retaining client-side TextMate highlighting, folding, indentation, commenting, and manual lookup with Restricted Mode support.

## 0.2.0 (2026-12-03) — M1.1 Stabilization & M2 Shared Language Intelligence
- Added `@mdl-tools/registry`, `@mdl-tools/analysis`, `@mdl-tools/lint`, and VS Code hover/completion/signature help/diagnostics.

## 0.1.0 (2026-12-03) — M1 Basic VS Code Extension
- Added `@mdl-tools/syntax`, generated TextMate grammar, folding, indentation, object commenting, `#lang mdl` detection, and manual lookup.
