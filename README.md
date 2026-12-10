# MDL Language Support for Visual Studio Code

A maintainable Visual Studio Code extension, Language Server (`mdl-language-server`), and shared static-analysis foundation for the MDL programming language, targeting both historical MDL sources (`.mdl`, `.mud`, ITS archives) and modern `#lang mdl` development with [MDL-Racket](https://github.com/quaat/mdl-racket).

## Verified Status

- **M0 (Phase 0 Architecture & Conformance)**: `PASS` — [M0 Report](docs/evidence/M0/REPORT.md)
- **M1 (Phase 1 Basic VS Code Extension & `mdl-syntax`)**: `PASS` (formally accepted) — [M1.1 Report](docs/evidence/M1.1/REPORT.md)
- **M2 (Phase 2 Shared Language Intelligence & `mdl-lint`)**: `PASS` (`0.2.0` RC) — [M2 Report](docs/evidence/M2/REPORT.md)
- **M2.1 (Semantic Stabilization)**: `PASS` (case-sensitive resolution, explicit `EvalContext`, registry v2, strict lint contract) — [M2.1 Report](docs/evidence/M2.1/REPORT.md)
- **M3 (Phase 3 Workspace Intelligence & Language Server)**: `PASS` (`0.3.0` RC) — [M3 Performance](docs/evidence/M3/PERFORMANCE.md) | [M3 Report](docs/evidence/M3/REPORT.md)
- **M3.1 (Production Stabilization)**: `PASS` (`0.3.1` RC) — [M3.1 Report](docs/evidence/M3.1/REPORT.md) | [Install Guide](docs/INSTALL.md)
- **M4 (Conservative Formatter)**: `PASS` (`0.4.0` RC) — [M4 Report](docs/evidence/M4/REPORT.md) | [Formatter Conformance](docs/evidence/M4/FORMATTER-CONFORMANCE.md) | [M4 Performance](docs/evidence/M4/PERFORMANCE.md)
- **M5 (Integrated MDL-Racket Developer Experience)**: `PASS` (`v0.5.0`, `v0.5.1`) — [M5 Report](docs/evidence/M5/REPORT.md) | [Runtime Compatibility](docs/evidence/M5/RUNTIME-COMPATIBILITY.md) | [Running MDL](docs/RUNNING-MDL.md) | [Testing MDL](docs/TESTING-MDL.md) | [M6 Feasibility](docs/M6-DEBUGGER-FEASIBILITY.md)
- **M5.2 & M6A (Interactive MDL Listener)**: `PASS` (released in `v0.7.1`) — [M6A Report](docs/evidence/M6A/REPORT.md) | [Interactive MDL](docs/INTERACTIVE-MDL.md) | [Listener Protocol](docs/LISTENER-PROTOCOL.md) | [Listener Threat Model](docs/LISTENER-THREAT-MODEL.md) | [Example 06](examples/06-interactive-listener/README.md)
- **M6B (Native MDL Source-Level Debugger)**: `PASS` (released in `v0.7.1`) — [M6B Report](docs/evidence/M6B/REPORT.md) | [Debugging MDL](docs/DEBUGGING-MDL.md) | [Debugger Protocol](docs/DEBUGGER-PROTOCOL.md) | [Example 07](examples/07-debugger/README.md)
- **M7.0 (Testing Stabilization & Feasibility)**: `PASS` (merged PR #10 / `quaat/mdl-racket#241`) — [M7.0 Report](docs/evidence/M7.0/REPORT.md)
- **M7.1 (Upstream Native MDL Testing Runtime)**: `PASS` (merged `quaat/mdl-racket#242` @ `fc09b27`) — [M7.1 Acceptance](docs/evidence/M7.1/ACCEPTANCE.md)
- **M7.2 & M7.2.1 (Shared Native Testing Orchestration & `mdl-test` CLI)**: `PASS` (merged PR #11 / `dd75a82`; target `0.8.0`) — [M7.2 Report](docs/evidence/M7.2/REPORT.md) | [M7.2.1 Report](docs/evidence/M7.2.1/REPORT.md) | [Testing CLI](docs/TESTING-CLI.md) | [Example 08](examples/08-native-testing/README.md)
- **M7.2.2 & M7.2.3 (Cross-Repo Production Hardening & Contract Closure)**: `IN REVIEW` (PR #13 + `quaat/mdl-racket#246`) — [M7.2.2 Report](docs/evidence/M7.2.2/REPORT.md) | [M7.2.3 Report](docs/evidence/M7.2.3/REPORT.md) | [M7.3 Plan](docs/plans/M7.3-TEST-EXPLORER-PLAN.md)

> **Published vs. Unreleased Note:** The latest published GitHub Release is `v0.7.1` (containing `mdl-language-0.7.1.vsix`, `mdl-tools-lint-0.7.1.tgz`, `mdl-tools-language-server-0.7.1.tgz`, `mdl-tools-formatter-0.7.1.tgz`, `SHA256SUMS`, `PROVENANCE.json`). `@mdl-tools/test` (`mdl-tools-test-<ver>.tgz`), `@mdl-tools/repl` (`mdl-tools-repl-<ver>.tgz`), and the GNU Emacs archive (`mdl-emacs-<ver>.tar.gz`) are part of the 9-artifact M7.2.2 distribution in development on `main` / `feat/m7.2.2-prod-hardening` and are not part of the published `v0.7.1` release.
>
> **Platform Support Matrix (M7.2.2):** Linux (Racket 8.10 BC, Racket 8.14 CS; Node 20 & 22) and Windows (Racket 8.14 CS; Node 22) are verified in hosted CI. **macOS is explicitly `UNVERIFIED`**: `macos-15` hosted CI runners repeatedly failed provisioning, so macOS runtime, listener, debugger, CLI, and VS Code integration remain unverified.

## Supported and Unsupported Capabilities (`0.7.0`)

- **Supported**:
  - `.mdl`/`.mud` and `#lang mdl` detection, TextMate grammar generated from a single lexical spec, bracket matching, code folding, on-type indentation, object-aware commenting (`Ctrl+/` / `Cmd+/`), 14 snippets, offline Appendix 8 manual lookup, Restricted Mode (`untrustedWorkspaces: "limited"`), limited virtual workspaces (`virtualWorkspaces: "limited"`), and `mdl.project.json` schema validation (including `execution`).
  - `@mdl-tools/registry` (schema v2: 275 subroutines, 63 predefined types, verification states, 50 curated primitives).
  - `@mdl-tools/analysis` (case-sensitive semantic resolution, explicit `EvalContext`, conservative certainty-tagged diagnostics).
  - `@mdl-tools/workspace` (multi-root isolation, `mdl.project.json`, static `FLOAD` resolution with unified `fsPolicy.ts` containment checks, ReDoS-safe `glob.ts`, incremental invalidation, reverse `FLOAD` deps, binding-candidate navigation).
  - `@mdl-tools/formatter` & `mdl-fmt` (conservative non-evaluating document/range formatting, `mdl-fmt --check/--write/--diff/--stdin`, `mdl.project.json` `format` config, pre/post-edit AST & token-preservation validation).
  - `@mdl-tools/language-server` (`mdl-language-server --stdio`: `hover`, `completion` with prefix preservation, `signatureHelp`, `documentSymbol`, `workspace/symbol`, `definition`, `references`, `documentHighlight`, `documentFormatting`, `documentRangeFormatting`, `semanticTokens/full`, `publishDiagnostics`, `mdl.inspectCandidates`).
  - `@mdl-tools/lint` (`text`, `json`, `sarif` 2.1.0, `--strict`, `--max-file-size`, `--quiet`, `--allow-empty`, `mdl.project.json` auto-discovery).
  - `@mdl-tools/runtime`, `@mdl-tools/debug-adapter`, & VS Code execution/testing/listener/debugger (trust-gated `#lang mdl` and historical `FLOAD` execution via `mdl/loader`, `MDL: Check Runtime Installation`, `Run Current File`, `Run Project`, `Stop Execution`, `Create Project`, persistent interactive listener with 8 `mdl.*` commands, native `mdl` DAP source-level debugger with breakpoints/stepping/Locals/Globals/OBLISTs, dedicated `mdl-runtime` diagnostics, and static test discovery + `TestController`).
- **Unsupported**: Program standard input (`stdin`) during debugging, conditional breakpoints, expression evaluation in debug hover/watch, `setVariable`, loading `#lang mdl` modules into persistent listener sessions, automated rename refactoring, and automatic runtime installation.

See [docs/LANGUAGE-SUPPORT.md](docs/LANGUAGE-SUPPORT.md) for known limitations of static MDL resolution.

## Installation & Usage

See [docs/INSTALL.md](docs/INSTALL.md) for full GitHub Release artifact installation and SHA-256 checksum verification.

### VS Code Extension (`0.7.0`)
```bash
code --install-extension dist/mdl-language-0.7.0.vsix
```

### Standalone Language Server, Linter & Formatter
```bash
# Install from packed tarballs or workspace
npm install -g ./dist/mdl-tools-language-server-0.7.0.tgz ./dist/mdl-tools-lint-0.7.0.tgz ./dist/mdl-tools-formatter-0.7.0.tgz

# Run stdio LSP server (for Neovim, Emacs eglot/lsp-mode, Helix, etc.)
mdl-language-server --stdio

# Run standalone linter in CI
mdl-lint --strict --format sarif path/to/project/

# Check or format MDL files conservatively
mdl-fmt --check path/to/project/
```

### Standalone REPL and GNU Emacs

The interactive listener is also available without VS Code: `mdl-repl` is a terminal REPL backed by MDL-Racket ([packages/mdl-repl](packages/mdl-repl/README.md)), and [integrations/emacs](integrations/emacs/README.md) provides `mdl-mode`, a per-project `comint` REPL (`M-x mdl-repl`), and optional Eglot support. Install both user-locally with:

```bash
npm ci && scripts/install-local.sh   # --no-emacs for the CLI only; --uninstall to remove
```

### Multi-File Project Example (`mdl.project.json`)
```json
{
  "schemaVersion": 1,
  "profile": "historical",
  "sourceRoots": ["src"],
  "entryPoints": ["src/main.mud"],
  "pathMappings": {
    "PRIM NBIN": "src/prim.mud"
  }
}
```
```mdl
; src/main.mud
<FLOAD "defs.mud">
<DEFINE MAIN (X) #DECL ((X) FIX) <HELPER .X>>
```

## Development & Reproduction

```bash
npm ci
npm run fetch-corpora
npm run build
MDL_CI_STRICT=1 npm test
MDL_CI_STRICT=1 node scripts/measure-false-positives.mjs
MDL_CI_STRICT=1 npm run test:differential   # requires Racket + fetched corpora
npm run test:integration                    # runs VS Code 1.90.2 Electron tests
npm run package                             # builds dist/mdl-language-0.7.0.vsix
```

## Documentation & Evidence

- [Architecture](docs/ARCHITECTURE.md), [Development Plan](docs/DEVELOPMENT-PLAN.md), & [ADRs](docs/adr/) (`ADR-0001`–`ADR-0025`)
- User Guides: [Install Guide](docs/INSTALL.md), [Running MDL](docs/RUNNING-MDL.md), [Testing MDL](docs/TESTING-MDL.md), [Interactive MDL](docs/INTERACTIVE-MDL.md), & [Debugging MDL](docs/DEBUGGING-MDL.md)
- Protocols & Security: [Listener Protocol](docs/LISTENER-PROTOCOL.md), [Listener Threat Model](docs/LISTENER-THREAT-MODEL.md), [Debugger Protocol](docs/DEBUGGER-PROTOCOL.md), & [Security Model](docs/SECURITY.md)
- Language & Conformance: [Language Support](docs/LANGUAGE-SUPPORT.md), [Conformance & Divergences](docs/CONFORMANCE.md), [Syntax Traceability](docs/SYNTAX-TRACEABILITY.md), & [Diagnostics Reference](docs/DIAGNOSTICS.md)
- Milestone Reports: [M0](docs/evidence/M0/REPORT.md), [M1.1](docs/evidence/M1.1/REPORT.md), [M2](docs/evidence/M2/REPORT.md), [M2.1](docs/evidence/M2.1/REPORT.md), [M3](docs/evidence/M3/REPORT.md), [M3.1](docs/evidence/M3.1/REPORT.md), [M4](docs/evidence/M4/REPORT.md), [M5](docs/evidence/M5/REPORT.md), [M6A](docs/evidence/M6A/REPORT.md), & [M6B](docs/evidence/M6B/REPORT.md)
