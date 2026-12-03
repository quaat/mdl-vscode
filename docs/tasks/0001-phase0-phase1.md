# Task 0001 — Phase 0 and Phase 1 Implementation

- **Milestones**: M0, M1
- **Status**: In Progress
- **Scope**:
  - Scaffold npm workspaces monorepo (`packages/mdl-syntax`, `packages/vscode-mdl`).
  - Produce Phase 0 architecture, plan, language support, conformance, security, traceability, and ADR-0001..0010 documents.
  - Implement `mdl-syntax` (spec, lossless lexer, iterative CST parser, Racket AST projection, line index) with unit, property, and adversarial tests.
  - Fetch pinned corpora and run differential tests against `mdl/parser.rkt`.
  - Build TextMate grammar from `spec.ts` and run assertion + corpus tests.
  - Implement VS Code extension (folding, object-aware commenting, on-type indentation, manual lookup, `#lang mdl` detection, snippets), security tests, integration tests, and VSIX packaging.
  - Add GitHub Actions CI/conformance workflows and run independent subagent review.
