# Architecture

## Overview and Layering

`mdl-vscode` is organized as an npm workspaces monorepo (`packages/*`) so that
language intelligence is cleanly separated from VS Code editor bindings and
can be shared with a future Language Server (`mdl-language-server`) and
standalone linter CLI (`mdl-lint`).

```mermaid
flowchart TD
  Spec["packages/mdl-syntax/src/spec.ts\n(Single Lexical Specification)"] --> Lexer["packages/mdl-syntax/src/lexer.ts\n(Lossless Linear-Time Lexer)"]
  Spec --> GenGrammar["scripts/build-grammar.mjs\n-> mdl.tmLanguage.json"]
  Lexer --> Parser["packages/mdl-syntax/src/parser.ts\n(Iterative Error-Tolerant CST)"]
  Parser --> Project["packages/mdl-syntax/src/project-racket.ts\n(Racket AST Projection)"]
  Parser --> Phase2["Phase 2: packages/mdl-analysis\n(Registry + Diagnostics Engine)"]
  Phase2 --> Ext["packages/vscode-mdl\n(VS Code Extension)"]
  Phase2 --> LSP["Phase 3: packages/mdl-language-server\n(LSP Server)"]
  Phase2 --> Lint["Phase 2+: mdl-lint CLI"]
  Runtime["packages/mdl-runtime\n(Sole child_process Boundary, shell: false)"] --> Ext
  Runtime --> DAP["packages/mdl-debug-adapter\n(DAP Server)"]
  DAP --> Ext
  Oracle["Conformance Oracle\n(MDL-Racket parser.rkt @ f17e7b9 + Confusion)"] -. "Differential Test" .-> Project
```

### Editor-Independent Listener Frontends

`packages/mdl-repl` (`mdl-repl`) is a terminal frontend over `@mdl-tools/runtime`'s `MdlListenerSession`; `integrations/emacs` runs it under `comint` and uses `mdl-language-server --stdio` through Eglot. Form extraction and listener-input classification are shared from `@mdl-tools/analysis` (`forms.ts`) by VS Code, `mdl-repl`, and Emacs (via `mdl-repl --form-at/--form-before`). See ADR-0035.

## Planned Linter Architecture Finding

During Phase 0 investigation of `quaat/mdl-racket` at pinned commit
`f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` (and GitHub issues search for
`lint`), **no existing MDL linter, LSP, or editor integration design was
found** in `mdl-racket`.

Accordingly, this project defines the shared linter and language-intelligence
architecture here (see [ADR-0001](adr/0001-monorepo-layout.md) and
[ADR-0002](adr/0002-shared-core-typescript.md)) for maintainer confirmation:

- **`packages/mdl-syntax`** (M1): zero-dependency TypeScript package
  providing the canonical lexical specification, lossless lexer, iterative
  error-tolerant CST parser, `LineIndex` helpers, and Racket AST projection.
- **`packages/mdl-registry`** (M2A): machine-readable registry of 275 Appendix 2
  predefined subroutines and 63 Appendix 3 predefined types with manual links
  and conservative `mdl-racket` runtime compatibility status.
- **`packages/mdl-analysis`** (M2B): pure, editor-independent semantic analyzer
  consuming `mdl-syntax` and `mdl-registry` to produce certainty-tagged
  diagnostics, hover data, completion items, and signature help.
- **`packages/mdl-workspace`** (M3B): pure TypeScript workspace layer
  providing validated `mdl.project.json` configuration, static `FLOAD`
  dependency resolution with canonical containment checks, multi-root isolation,
  incremental invalidation, binding-candidate navigation, and semantic tokens.
- **`packages/mdl-formatter`** (M4): conservative, non-evaluating formatter
  and standalone `mdl-fmt` CLI consuming `mdl-syntax` (`ADR-0013`) with
  pre-edit abstention and post-edit token/CST/AST/idempotence validation.
- **`packages/mdl-lint`** (M2D/M2.1): standalone CLI linter (`text`/`json`/`sarif`)
  sharing `@mdl-tools/analysis` with `--strict` CI gating and bounded traversal.
- **`packages/mdl-language-server`** (M3A/C/D): standalone stdio LSP server
  using `vscode-languageserver` and `@mdl-tools/workspace`.
- **`packages/mdl-runtime`** (M5/M6A/M6B): trusted MDL-Racket runtime discovery,
  execution, diagnostic translation, test runner, persistent listener transport
  (`MdlListenerSession`/`MdlListenerManager`), and debug protocol client
  (`MdlDebugClient`). Sole package permitted to spawn `racket` (`shell: false`).
- **`packages/mdl-debug-adapter`** (M6B): Debug Adapter Protocol (`DAP`) stdio
  server delegating runtime process spawning to `@mdl-tools/runtime`.
- **`packages/vscode-mdl`** (M1/M3/M5/M6A/M6B): thin VS Code client launching
  bundled `dist/server.js` (LSP) and `dist/debugAdapter.js` (DAP), retaining
  client-side TextMate highlighting, folding, indentation, commenting, manual
  lookup, and trust-gated runtime/listener/debugger frontends.

## Resolving Lossless, Error-Tolerant, Non-Evaluating Parsing Without Duplicating Lexical Rules

`mdl-racket`'s `mdl/parser.rkt` is intentionally strict and fail-closed: it
drops comments and whitespace, raises `exn:fail:mdl-reader` on the first
syntax error, and allows a `read-eval` hook for `%`. It therefore cannot
serve as an editor/linter parser (see [ADR-0002](adr/0002-shared-core-typescript.md)).

To avoid duplicating lexical rules across the TypeScript parser and the
TextMate grammar ([ADR-0003](adr/0003-one-lexical-specification.md)):

1. `packages/mdl-syntax/src/spec.ts` is the single source of truth for
   delimiters, atom-terminating digraphs (`!]` and `!>`), reader prefixes,
   and number regexes, each annotated with manual section and `parser.rkt`
   line references.
2. `lexer.ts` imports `spec.ts` directly.
3. `scripts/build-grammar.mjs` imports `spec.ts` and injects the generated
   regex fragments into `packages/vscode-mdl/syntaxes/mdl.tmLanguage.src.json`
   to produce `mdl.tmLanguage.json`. A unit test verifies the committed
   grammar is up to date.
4. `scripts/differential.mjs` continuously validates `mdl-syntax` against
   `mdl/parser.rkt` via `conformance/racket/dump-ast.rkt`.
5. A written proposal ([MDL-RACKET-0001](proposals/MDL-RACKET-0001-shared-lexical-spec.md),
   not submitted) outlines how `mdl-racket` could consume or export the same
   lexical specification.

## Concrete Syntax Tree (CST) Design

- **Lossless**: every character of the input `[0, text.length)` belongs to
  exactly one token in `lex(text)`. Concatenating all leaf tokens in CST
  order reproduces the original source text byte-for-byte.
- **Iterative**: `parse(text)` uses an explicit container stack (no
  recursion over nesting depth), preventing stack overflows on adversarial
  inputs such as 1,000,000 `<` characters.
- **Error-tolerant**:
  - Containers (`Form`, `List`, `Vector`, `UVector`, `Template`) record
    `open`, `close` (optional), and `missingClose: boolean`.
  - When a closer matches an outer open container, inner unclosed containers
    are closed with `missingClose: true` and `MDL-SYN-002` diagnostics,
    allowing parsing of the remainder of the file to continue.
  - Stray closers are wrapped in `Error` nodes (`MDL-SYN-003`) and skipped.
  - Incomplete prefixes (`'`, `.`, `,`, `!`, `%`, `%%`, `;`, `#TYPE`) at EOF
    or before a closing delimiter produce `MDL-SYN-004` diagnostics without
    aborting the parse.

## Language Semantics Handling (Phase 1 vs Phase 2/3)

### Dynamic Binding
MDL uses dynamic binding for `LVAL` (`.X`) and `GVAL` (`,X`), with `SET`,
`SETG`, `BIND`, `PROG`, `REPEAT`, and `FUNCTION` parameters creating runtime
bindings.
- **Phase 1**: `LVal` and `GVal` are represented purely syntactically as CST
  nodes. No unbound-variable errors are emitted.
- **Phase 2/3**: Diagnostics follow [ADR-0006](adr/0006-dynamic-binding-certainty.md):
  diagnostics carry `certainty: "proven" | "likely" | "unknown"`. Unbound or
  undefined names are never reported as errors.

### OBLIST-Qualified ATOMs
Per manual §15.3 and `mdl-atom`/`resolve-pname` in `mdl/runtime/core.rkt`:
- **Phase 1**: `lexer.ts` unescapes `\` sequences to compute `pname` and
  splits on `!-` trailers in the processed string, recording `trailers: string[]`
  (where `""` denotes the ROOT OBLIST `!-`separator).
- **Phase 2/3**: Static atom identity is `(pname, trailerPath)` when
  explicitly qualified, or dynamically resolved via `.OBLIST`. Literal
  `BLOCK`/`ENDBLOCK` pairs may be tracked; dynamic `.OBLIST` mutations are
  marked uncertain ([ADR-0005](adr/0005-oblist-qualified-atoms.md)).

### Read-Time Evaluation (`%` and `%%`)
Per manual §17.1.1, `%form` evaluates `form` at read time and splices the
result, while `%%form` evaluates `form` for side effects and discards the
result.
- **Phase 1**: `%` and `%%` are parsed into `ReadMacro` CST nodes whose
  payload is parsed syntactically and **never evaluated**
  ([ADR-0004](adr/0004-non-evaluating-parsing.md)).
- **Phase 2/3**: The document records `hasReadTimeEvaluation: boolean`;
  values produced or modified by `%`/`%%` are treated as `unknown`.

### Reader Customization (`READ-TABLE` / `PARSE-TABLE`)
Per manual §17.1.3, programs can mutate `.READ-TABLE` or `.PARSE-TABLE` to
redefine character dispatch during `READ` or `PARSE`.
- **Phase 1**: Lexing and parsing always use the standard MDL lexical table
  and never execute user read-table handlers.
- **Phase 2/3**: Static patterns (`SET`, `SETG`, or `BIND` of `READ-TABLE` or
  `PARSE-TABLE`, or `PUT .READ-TABLE`) mark the remainder of the file
  `readerUncertain: true` ([ADR-0004](adr/0004-non-evaluating-parsing.md)),
  downgrading subsequent syntax/semantic diagnostics to warnings/info.

### Macro Operations (`DEFMAC` and `EXPAND`)
Per manual §17.2, `DEFMAC` defines compile/eval-time macros that transform
forms arbitrarily.
- **Phase 1**: `DEFMAC` and `EXPAND` calls are parsed as ordinary `Form`
  nodes.
- **Phase 2/3**: Macro-expanded results and bindings introduced by macros are
  treated as `unknown`; macro calls are never evaluated.

### Incomplete Source Code
- **Phase 1**: The lexer marks unterminated strings (`MDL-SYN-001`) and
  unterminated escapes/characters (`MDL-SYN-008`) without throwing. The CST
  parser marks unclosed containers (`missingClose: true`, `MDL-SYN-002`) and
  dangling prefixes (`MDL-SYN-004`). Object-aware commenting refuses to edit
  incomplete target objects rather than corrupting surrounding code.
- **Phase 2/3**: Analysis operates on partial CSTs, skipping incomplete
  subtrees for semantic checks while still offering completions and hover on
  complete surrounding nodes.
