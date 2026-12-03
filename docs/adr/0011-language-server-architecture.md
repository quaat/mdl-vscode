# ADR-0011: Language Server Architecture (`@mdl-tools/language-server`)

- **Status**: Accepted (M3A, `v0.3.0`)
- **Context**: M2 established `@mdl-tools/registry`, `@mdl-tools/analysis`, and `@mdl-tools/lint` with VS Code client-side providers. Multi-file navigation, workspace symbols, semantic tokens, and editor-agnostic reuse require a standard Language Server Protocol (LSP) server.
- **Decision**:
  1. Implement `packages/mdl-language-server` (`@mdl-tools/language-server`) using the pinned Node.js LSP SDKs (`vscode-languageserver@9.0.1`, `vscode-languageserver-textdocument@1.0.12`, `vscode-uri@3.0.8`) over stdio (`--stdio`), without a custom JSON-RPC stack.
  2. Delegate all workspace indexing, `FLOAD` dependency resolution, and cross-file queries to the pure TypeScript `@mdl-tools/workspace` package, which has zero VS Code or LSP dependencies.
  3. Migrate hover, completion, signature help, and diagnostics out of `packages/vscode-mdl` into `@mdl-tools/language-server` so no duplicate client-side semantic providers run simultaneously.
  4. Retain TextMate highlighting, folding, on-type indentation, object-aware commenting, `#lang mdl` detection, and manual lookup on the client side for immediate responsiveness and graceful fallback if the server stops.
  5. Bundle `dist/server.js` directly inside `packages/vscode-mdl` and launch **only** that extension-owned entry point via `vscode-languageclient@9.0.1`; never launch workspace-configured executables.
- **Consequences**: Both VS Code and any external LSP-capable editor share identical, non-evaluating, Racket-independent language intelligence while preserving Restricted Mode (`untrustedWorkspaces: true`).
