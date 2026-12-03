# ADR-0008: Security Model and Resource Bounds

- **Status**: Accepted
- **Date**: 2026-12-03

## Context
Opening untrusted or malformed MDL files must never execute code, spawn processes, access the network, or exhaust memory/stack.

## Decision
- Never evaluate MDL or import `child_process`, `vm`, `eval`, `new Function`, `worker_threads`, or network modules in shipped code (enforced by automated bundle scan tests).
- Declare `untrustedWorkspaces: { supported: true }` and `virtualWorkspaces: true` for Phase 1.
- Enforce `mdl.maxFileSize` (default `4,194,304` chars), linear-time lexing with a `2,000,000` token cap, and strictly iterative CST parsing (explicit stack, zero recursion).
- Future execution features must require Workspace Trust and an explicit user command, and must never expose a REPL.

## Alternatives Considered
- Unbounded recursive-descent parser: vulnerable to stack overflow on deeply nested `<...` inputs.

## Consequences
Safe opening of untrusted historical and adversarial files.
