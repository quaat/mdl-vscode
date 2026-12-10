# Changelog

## Unreleased (M7.2 / M7.2.1 / M7.2.2 — Pre-`0.8.0`)

- **Native Testing Orchestration & Standalone `mdl-test` CLI (`M7.2`, `M7.2.1`)**:
  - Added `@mdl-tools/test` (`mdl-test`) with JSON v1 and JUnit XML reporters, `--suite-timeout`, bounded legacy child output, and strict freshness/path-containment checks.
- **Standalone REPL & GNU Emacs Distribution (`M7.2.2`)**:
  - Integrated `@mdl-tools/repl` (`mdl-tools-repl-<ver>.tgz`) and `mdl-emacs-<ver>.tar.gz` into the 9-artifact release manifest with transactional draft/publish recovery and isolated smoke tests.
- **Platform Support Note**: Linux (BC/CS) and Windows (CS) are verified; macOS remains explicitly `UNVERIFIED` pending hosted runner availability.

## 0.7.1

- **Release Recovery & Production Debugger Release**:
  - `v0.7.0` was tagged at `5c25ad9` but its release workflow (`48264017552`) was cancelled before artifact upload (`package-and-verify` and `publish-release` skipped; zero artifacts published). The `v0.7.0` tag is preserved for historical traceability.
  - `v0.7.1` publishes the native MDL source-level debugger (`M6B`), persistent interactive listener (`M6A`), the Racket CS listener-deadlock fix and CI/CD hardening (PR #8), and centralized runtime compatibility provenance (`runtime-compatibility.json`) with mandatory packaged-VSIX listener & debugger verification.

## 0.7.0 (Tagged Only — No Artifacts Published)

- **Native MDL Source-Level Debugger (`M6B`)**:
  - Added bundled `@mdl-tools/debug-adapter` (`dist/debugAdapter.js`) and VS Code `mdl` debugger integration (`type: "mdl"`), supporting `#lang mdl` and `fload-loader` debugging, line breakpoints with relocation and pending `FLOAD` resolution, stepping (`continue`, `next`, `stepIn`, `stepOut`, `pause`, `terminate`), call stack with source attribution, and side-effect-free bounded `Locals`/`Globals`/`OBLISTs` inspection.
  - Enforced Workspace Trust (`Restricted Mode` refusal), user-scoped executable resolution, and saved-source checks before launch.

## 0.6.0 (Unreleased)

- **Persistent Interactive MDL Listener (`M6A`) & M5.2 Stabilization**:
  - Added persistent interactive MDL listener frontend with 8 `mdl.*` commands (`Start`, `Show`, `Evaluate Selection`, `Evaluate Current Form`, `Load File`, `Interrupt`, `Reset`, `Stop`) gated by Workspace Trust and local `file:` roots.
  - Hardened release provenance, `mdl.runProject` dirty-document save ordering, split-CRLF terminal buffering, and terminal object-identity retention tests.

## 0.5.1

- **Preserve MDL Execution Terminal Output**:
  - Updated `runInTerminal` / `createExecutionPty` (`packages/vscode-mdl/src/runtime/terminal.ts`, `terminalPty.ts`) so subprocess exit and launch failures leave the integrated terminal open with all stdout/stderr, execution summary, and a manual-close hint instead of firing `onDidClose`.
  - Added explicit `"pending" | "running" | "completed" | "closed"` terminal lifecycle state so completed terminals ignore keyboard input, closing an active terminal cancels its subprocess, and closing a completed terminal disposes emitters cleanly.
  - Documented terminal retention and explicit MDL output requirements (`PRIN1`/`PRINC`/`PRINT`) in `docs/RUNNING-MDL.md`.

## 0.2.0

- **M2 Shared Language Intelligence**:
  - Added `@mdl-tools/registry` (275 Appendix 2 subroutines, 63 Appendix 3 predefined types, pinned manual references, conservative `mdl-racket` runtime status).
  - Added `@mdl-tools/analysis` (certainty-tagged semantic, compatibility, dynamic-feature, and style diagnostics; hover, context-sensitive completion, and CST-based signature help).
  - Integrated hover, completion, signature help, and live diagnostics into VS Code (`quaat.mdl-language`), with debouncing, cancellation, bounded LRU cache, and `mdl.manual.baseUrl` application scope.
  - Added standalone `@mdl-tools/lint` (`mdl-lint`) CLI with `text`, `json`, and `sarif` output sharing the exact analysis engine.

## 0.1.0

- Initial Phase 1 release (M1.1 stabilized): TextMate grammar, `.mdl`/`.mud` and
  `#lang mdl` support, bracket matching, folding, on-type indentation,
  symmetric object-aware commenting, snippets, manual lookup, bounded LRU
  cache, and Restricted Mode support.
