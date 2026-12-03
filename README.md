# MDL Language Support for Visual Studio Code

A maintainable Visual Studio Code extension and shared static-analysis
foundation for the MDL programming language, targeting both historical MDL
sources (`.mdl`, `.mud`, ITS archives) and modern `#lang mdl` development with
[MDL-Racket](https://github.com/quaat/mdl-racket).

## Verified Status

- **M0 (Phase 0 Architecture & Conformance)**: `PASS` — [M0 Report](docs/evidence/M0/REPORT.md)
- **M1 (Phase 1 Basic VS Code Extension & `mdl-syntax`)**: `PASS` (formally accepted; multi-OS CI & Restricted Mode verified) — [M1.1 Report](docs/evidence/M1.1/REPORT.md)
- **M2 (Phase 2 Shared Language Intelligence & `mdl-lint`)**: `PASS` (`0.2.0` RC; multi-OS CI, Restricted Mode, & differential conformance verified) — [M2 Report](docs/evidence/M2/REPORT.md)
- **Next Milestone**: **M3 (Phase 3 Language Server Protocol)** — `mdl-language-server` ([Development Plan](docs/DEVELOPMENT-PLAN.md)).

## Supported and Unsupported Capabilities (`0.2.0`)

- **Supported**: `.mdl`/`.mud` and `#lang mdl` detection; TextMate grammar
  generated from a single lexical spec; bracket matching and auto-closing;
  code folding (containers, strings, comments); on-type alignment indentation
  (preserving multi-line strings); object-aware commenting (`Ctrl+/` / `Cmd+/`);
  14 MDL snippets; offline manual lookup (`Appendix 8` index); full offline
  operation without Racket; shared `@mdl-tools/registry` (275 subroutines, 63
  types); `@mdl-tools/analysis` certainty-tagged diagnostics, hover, completion,
  signature help, and document symbols; standalone `@mdl-tools/lint` CLI
  (`text`, `json`, `sarif`).
- **Unsupported in Phase 2**: LSP server & cross-file `FLOAD` workspace graph
  (Phase 3), general code formatting beyond newline indentation (Phase 4), and
  MDL code execution/REPL.

See [docs/LANGUAGE-SUPPORT.md](docs/LANGUAGE-SUPPORT.md) for known limitations.

## Development & Reproduction

```bash
npm ci
npm run fetch-corpora
npm run build
npm test
npm run test:differential   # requires Racket + fetched corpora
npm run test:integration    # runs VS Code 1.90.2 Electron tests
npm run package             # builds dist/mdl-language-0.2.0.vsix
npx mdl-lint --format text path/to/file.mdl
```

## Documentation & Evidence

- [Architecture](docs/ARCHITECTURE.md) & [ADRs](docs/adr/)
- [Conformance & Divergences](docs/CONFORMANCE.md) & [Syntax Traceability](docs/SYNTAX-TRACEABILITY.md)
- [Security Model](docs/SECURITY.md)
- [M1 Evidence Report](docs/evidence/M1/REPORT.md) & [M1.1 Report](docs/evidence/M1.1/REPORT.md)
- [M2 Evidence Report](docs/evidence/M2/REPORT.md) & [M2 Independent Review](docs/evidence/M2/INDEPENDENT-REVIEW.md)
- [Diagnostics Reference](docs/DIAGNOSTICS.md) & [Runtime Compatibility](docs/RUNTIME-COMPATIBILITY.md)
