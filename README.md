# MDL Language Support for Visual Studio Code

A maintainable Visual Studio Code extension and shared static-analysis
foundation for the MDL programming language, targeting both historical MDL
sources (`.mdl`, `.mud`, ITS archives) and modern `#lang mdl` development with
[MDL-Racket](https://github.com/quaat/mdl-racket).

## Verified Status

- **M0 (Phase 0 Architecture & Conformance)**: `PASS` — [M0 Report](docs/evidence/M0/REPORT.md)
- **M1 (Phase 1 Basic VS Code Extension & `mdl-syntax`)**: `PASS` (formally accepted; multi-OS CI & Restricted Mode verified) — [M1.1 Report](docs/evidence/M1.1/REPORT.md)
- **Next Milestone**: **M2 (Phase 2 Shared Language Intelligence)** — `mdl-registry`, `mdl-analysis`, hover/completion/signature help, and `mdl-lint` CLI ([Development Plan](docs/DEVELOPMENT-PLAN.md)).

## Supported and Unsupported Capabilities (Phase 1)

- **Supported**: `.mdl`/`.mud` and `#lang mdl` detection; TextMate grammar
  generated from a single lexical spec; bracket matching and auto-closing;
  code folding (containers, strings, comments); on-type alignment indentation
  (preserving multi-line strings); object-aware commenting (`Ctrl+/` / `Cmd+/`);
  14 MDL snippets; offline manual lookup (`Appendix 8` index); full offline
  operation without Racket.
- **Unsupported in Phase 1**: hover/completion/signature help/semantic linting
  (Phase 2), LSP navigation & `FLOAD` graph (Phase 3), formatting beyond
  newline indentation (Phase 4), and MDL code execution/REPL.

See [docs/LANGUAGE-SUPPORT.md](docs/LANGUAGE-SUPPORT.md) for known limitations.

## Development & Reproduction

```bash
npm ci
npm run fetch-corpora
npm run build
npm test
npm run test:differential   # requires Racket + fetched corpora
npm run test:integration    # runs VS Code 1.90.2 Electron tests
npm run package             # builds dist/mdl-language-0.1.0.vsix
```

## Documentation & Evidence

- [Architecture](docs/ARCHITECTURE.md) & [ADRs](docs/adr/)
- [Conformance & Divergences](docs/CONFORMANCE.md) & [Syntax Traceability](docs/SYNTAX-TRACEABILITY.md)
- [Security Model](docs/SECURITY.md)
- [M1 Evidence Report](docs/evidence/M1/REPORT.md) & [Independent Review](docs/evidence/M1/INDEPENDENT-REVIEW.md)
