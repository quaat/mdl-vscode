# ADR-0004: Non-Evaluating Parsing

- **Status**: Accepted
- **Date**: 2026-12-03

## Context
MDL supports read-time evaluation (`%`, `%%`), mutable read tables (`READ-TABLE`, `PARSE-TABLE`), and eval-time macros (`DEFMAC`, `EXPAND`). Evaluating untrusted source files during editing or linting is a security risk.

## Decision
Never evaluate MDL code in `mdl-syntax`, `mdl-analysis`, or `vscode-mdl`:
- `%` and `%%` produce `ReadMacro` CST nodes whose payload is parsed syntactically.
- Documents record `hasReadTimeEvaluation`; Phase 2 analysis treats `%`/`%%` results as `unknown`.
- Static mutations to `READ-TABLE` / `PARSE-TABLE` (`SET`, `SETG`, `BIND`, `PUT .READ-TABLE`) will mark the remainder of the file `readerUncertain` in Phase 2 while continuing lexing with the default table.
- `DEFMAC` and `EXPAND` results are treated as `unknown`.

## Alternatives Considered
- Sandboxed read-time evaluation: still unsafe and non-deterministic for static editor tooling.

## Consequences
100% static, side-effect-free parsing; dynamic reader/macro constructs yield conservative `unknown` analysis results rather than false errors.
