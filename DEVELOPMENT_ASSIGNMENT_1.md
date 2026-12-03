# Development assignment — MDL Language Support for Visual Studio Code

## Objective

Establish a high-quality, maintainable Visual Studio Code extension for the MDL programming language, targeting both historical MDL source code and modern MDL application development using MDL-Racket.

The project should become the foundation of a modern MDL development environment, rather than merely a syntax highlighting extension.

## References

Treat the following as primary sources:

- Original MDL language manual: https://mdl-language.readthedocs.io/
- MDL-Racket: https://github.com/quaat/mdl-racket
- VS Code Language Extension API: https://code.visualstudio.com/api/language-extensions/overview
- TextMate grammar integration: https://code.visualstudio.com/api/language-extensions/syntax-highlight-guide
- Language Server Protocol integration: https://code.visualstudio.com/api/language-extensions/language-server-extension-guide

Use the original MDL manual as the normative source for historical language semantics. Use the MDL-Racket implementation and pinned reference interpreter as implementation and conformance evidence.

Do not silently redefine historical MDL to accommodate implementation limitations.

## Phase 0 — Investigation and architectural preparation

Inspect MDL-Racket's reader, compiler, runtime, language integration, conformance fixtures and coverage documentation.

Investigate the planned MDL linter architecture and identify components that should be shared between the linter and the VS Code extension.

Produce:

- `docs/ARCHITECTURE.md`
- `docs/DEVELOPMENT-PLAN.md`
- `docs/LANGUAGE-SUPPORT.md`
- `docs/CONFORMANCE.md`
- `docs/SECURITY.md`
- `AGENTS.md`
- Architecture decision records
- A manual-to-implementation syntax traceability matrix
- Milestones with measurable acceptance criteria

Resolve how to support lossless, error-tolerant and non-evaluating parsing without duplicating the runtime's lexical rules unnecessarily.

Explicitly address dynamic binding, OBLIST-qualified ATOMs, read-time evaluation, reader customization, macro operations and incomplete source code.

## Phase 1 — Basic Visual Studio Code extension

Implement the initial extension using TypeScript and a TextMate grammar.

Support:

- `.mdl` and `.mud` source files.
- `#lang mdl` language detection.
- Syntax highlighting for original MDL reader constructs.
- Bracket matching and automatic closing where semantically appropriate.
- Code folding.
- Basic indentation.
- Object-aware commenting.
- Function and language construct snippets.
- Links to the original MDL documentation.

Pay particular attention to multiline strings, structured comments, SEGMENTs, UVECTORs, CHARACTER literals, escaped ATOMs, OBLIST trailers and reader prefixes.

The extension must provide basic editing features without requiring Racket or MDL-Racket to be installed.

## Phase 2 — Shared language intelligence

Establish a machine-readable registry of MDL predefined subroutines, special forms, argument conventions and predefined types.

Associate each entry with its original manual reference and verified runtime implementation status.

Implement hover documentation, context-sensitive completion, signature help and shared linter diagnostics.

Do not maintain independent diagnostic rules in the editor if they belong in the shared analysis engine.

## Phase 3 — Language server and project-aware development

Introduce an editor-independent Language Server Protocol implementation using the shared MDL analysis core.

Support document symbols, workspace symbols, navigation, reference discovery, semantic highlighting and statically resolvable FLOAD relationships.

Implement conservative formatting only after proving that comments, reader semantics, string contents and source representations are preserved.

Treat dynamically resolved bindings and macros as potentially unknown. Never present uncertain static analysis results as proven errors.

## Security requirements

Never evaluate MDL source code as part of highlighting, parsing, indexing, completion, formatting or linting.

Treat `%`, `%%`, custom read tables and macro execution as potentially side-effectful.

Require explicit developer actions and appropriate VS Code Workspace Trust for execution features.

Use bounded resource consumption for parsing and indexing untrusted source files.

## Quality assurance

Create automated grammar fixtures, parser tests, diagnostic tests, language server protocol tests, security tests and actual VS Code integration tests.

Use historical source code, the original manual, MDL-Racket's conformance fixtures and modern MDL applications as complementary test corpora.

Pin external source revisions and dependencies.

Maintain a clear separation between verified historical language support and verified runtime compatibility.

Configure CI on Linux, Windows and macOS for the declared supported functionality.

## Delivery

The initial milestone must produce a working VSIX extension, documented development instructions and reproducible test results.

Do not publish to the Marketplace without maintainer approval.

Do not introduce changes to MDL-Racket without separately documenting the rationale and submitting them for review.

Start with Phase 0 and Phase 1. Establish explicit acceptance evidence before proceeding to the language server and advanced runtime integration.