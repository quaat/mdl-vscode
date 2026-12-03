# Changelog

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
