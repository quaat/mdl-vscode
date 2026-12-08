# Development Plan

## Prerequisites and Commands

- **Node.js**: >= 20 (tested with Node 22 / 25, `.nvmrc` = 22).
- **Racket** (optional; required only for `test:differential`): Racket 8.10 BC
  or 9.3 CS with `mdl-racket` fetched via `npm run fetch-corpora`.

Common commands:

```bash
npm ci                 # install pinned dependencies
npm run fetch-corpora  # fetch pinned mdl-docs, mit_zork, mdlzork, mdl-racket
npm run build          # compile TypeScript packages, build grammar, bundle extension
npm test               # run unit, property, adversarial, grammar, and security tests
npm run test:differential  # compare mdl-syntax AST projection against mdl/parser.rkt
npm run test:integration   # run VS Code Electron integration tests
npm run package        # produce dist/mdl-language-0.1.0.vsix
```

## Milestones and Acceptance Criteria

### M0 — Phase 0: Investigation and Architectural Preparation
- **Criteria**:
  1. All Phase 0 documents exist: `AGENTS.md`, `docs/ARCHITECTURE.md`,
     `docs/DEVELOPMENT-PLAN.md`, `docs/LANGUAGE-SUPPORT.md`,
     `docs/CONFORMANCE.md`, `docs/SECURITY.md`, `docs/SYNTAX-TRACEABILITY.md`,
     `docs/STATUS.md`, `docs/adr/0001`–`0010`, `conformance/divergences.json`,
     and `docs/proposals/MDL-RACKET-0001-shared-lexical-spec.md`.
  2. Every row in `docs/SYNTAX-TRACEABILITY.md` has a pinned manual link
     (commit `89707367b951ea79bedc71f51ab213886e0f62ce`), a `parser.rkt`
     line reference at `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`, and an
     explicit status.

### M1 — Phase 1: Basic Visual Studio Code Extension
- **Criteria**:
  - **(a)** `npm ci && npm run build && npm test` exits 0 on Linux.
  - **(b)** Every Phase 1 traceability row has at least one TextMate grammar
    assertion fixture and at least one lexer/parser unit test.
  - **(c)** The lossless property (concatenated token/CST text equals input)
    holds on 100% of fetched corpus files and on 10,000 `fast-check` generated
    inputs.
  - **(d)** Zero uncaught exceptions and < 2 s per file on the fetched corpus
    and on adversarial inputs (1M `<`, 5 MB string, trailing `\`, trailing
    `!\`, 100k unterminated strings, random bytes).
  - **(e)** Differential test against `mdl/parser.rkt` at `f17e7b9` has 0
    undocumented mismatches (`MISMATCH`).
  - **(f)** The TextMate grammar's rule stack returns to the initial state at
    EOF for every corpus file that `mdl-syntax` finds balanced and free of
    unterminated tokens (any exceptions documented).
  - **(g)** VS Code integration tests pass locally on Linux (or are recorded
    as `BLOCKED` with exact environment error).
  - **(h)** `npm run package` produces `dist/mdl-language-0.1.0.vsix`, and
    installing it into an isolated `--extensions-dir` lists
    `quaat.mdl-language@0.1.0`.
  - **(i)** Security tests pass (bundle scan for forbidden APIs, manifest
    trust checks, bounded resource limits).
  - **(j)** GitHub Actions CI workflows cover `ubuntu-24.04`, `windows-2022`,
    and `macos-14` (`NOT RUN` until pushed).

### M2 — Phase 2: Shared Language Intelligence (`0.2.0`)
- Machine-readable registry of 100% of Appendix 2 predefined subroutines and
  Appendix 3 types, each linked to its pinned manual section and verified
  runtime status from `mdl-racket`'s `docs/conformance/coverage.json`.
- `packages/mdl-analysis` providing hover documentation, context-sensitive
  completion, signature help, and certainty-tagged diagnostics.
- `mdl-lint` CLI sharing `packages/mdl-analysis` with zero duplicated rules in
  `packages/vscode-mdl`.

### M2.1 & M3 — Semantic Stabilization, Workspace Intelligence, and Language Server (`0.3.0`)
- **M2.1**: Case-sensitive semantic resolution (`@mdl-tools/registry` schema v2, `@mdl-tools/analysis`), explicit `EvalContext`, conservative arity/applicability diagnostics, prototype-safe dictionary/config handling, strict `@mdl-tools/lint` CI/CD contract, and fail-closed false-positive gating.
- **M3 (`@mdl-tools/workspace`, `@mdl-tools/language-server`, `quaat.mdl-language@0.3.0`)**:
  - `packages/mdl-workspace`: validated `mdl.project.json`, static `FLOAD` path resolution with canonical symlink/junction containment checks, multi-root isolation, incremental invalidation, binding-candidate navigation, and semantic tokens.
  - `packages/mdl-language-server`: standalone stdio LSP server (`utf-16`, `hover`, `completion`, `signatureHelp`, `documentSymbol`, `workspace/symbol`, `definition`, `references`, `documentHighlight`, `semanticTokens/full`, `publishDiagnostics`), verified via direct stdio JSON-RPC tests and offline tarball smoke test.
  - `packages/vscode-mdl`: migrated to `vscode-languageclient` launching only bundled `dist/server.js`, retaining client-side TextMate, folding, indentation, commenting, and manual lookup with Restricted Mode support.

### M4 — Conservative Formatter (`0.4.0`)
- Formatting gated on automated proof that comments, reader semantics, string
  contents, and source representations are preserved byte-identically across
  the historical and modern corpora (`@mdl-tools/formatter`, `mdl-fmt`, LSP/VS Code integration).

### M5 — Integrated MDL-Racket Developer Experience (`0.5.0` / `0.5.1`)
- `@mdl-tools/runtime`: trusted capability probing (`probeRuntime`), `#lang mdl` and `FLOAD` execution without shell interpolation, runtime diagnostic translation, and static test discovery + `TestController`.
- Enforced Workspace Trust (`Restricted Mode` refusal), user-scoped executable resolution, and retained execution terminal output (`0.5.1`).

### M5.2 & M6A — Release Hardening & Persistent Interactive MDL Listener (`0.6.0`)
- Hardened release publication (`scripts/lib/publish-release.mjs`) and provenance (`scripts/generate-provenance.mjs`).
- Added persistent interactive MDL listener (`mdl/listener-protocol`, `MdlListenerSession`, `MdlListenerManager`, and 8 VS Code `mdl.*` commands).

### M6B — Native MDL Source-Level Debugger (`0.7.0`)
- Source-location preservation (`mdl-source-loc`), native debug hooks, bounded side-effect-free `Locals`/`Globals`/`OBLISTs` inspection (`mdl/debug-protocol`), `@mdl-tools/debug-adapter` (`DAP` over stdio), and trust-gated VS Code `mdl` debugger integration.

## Publishing Policy

- Do **not** publish to the Visual Studio Code Marketplace without explicit
  maintainer approval.
- Verify `LICENSE` (MIT-0), `README.md`, `CHANGELOG.md`, and `vsce ls`
  contents before any release tag.
