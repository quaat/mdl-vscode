# `@mdl-tools/language-server`

Standalone, non-evaluating Language Server Protocol (LSP) server for historical MDL and MDL-Racket.

## Usage

```bash
mdl-language-server --stdio
```

Supports `initialize`, `textDocument/didOpen|didChange|didSave|didClose`, `textDocument/hover`, `textDocument/completion`, `textDocument/signatureHelp`, `textDocument/documentSymbol`, `workspace/symbol`, `textDocument/definition`, `textDocument/references`, `textDocument/documentHighlight`, `textDocument/semanticTokens/full`, and `textDocument/publishDiagnostics`.
