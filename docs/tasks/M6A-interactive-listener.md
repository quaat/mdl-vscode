# Task M6A — Interactive MDL Listener & M5.2 Stabilization (`0.6.0`)

- **Branch (`mdl-vscode`)**: `m6a-interactive-listener` (based on `m5.2-stabilization` `9904aa2`)
- **Upstream Issue (`quaat/mdl-racket`)**: <https://github.com/quaat/mdl-racket/issues/238>
- **Upstream PR (`quaat/mdl-racket`)**: <https://github.com/quaat/mdl-racket/pull/239> (`feat/m6a-listener` @ `9f9780326ec2d1f46f76c1d7d7a38dd75e8236aa`)
- **Target Version**: `0.6.0`

## Stages

1. **M5.2 (`9904aa2`)**: `v0.5.1` release recovery, `publish-release.mjs` extraction + 11 tests, `generate-provenance.mjs` schema v1 + strict inventory, `mdl.runProject` dirty-save ordering, terminal identity + split-CRLF tests, doc reconciliation.
2. **M6A.0**: [LISTENER-CONFORMANCE-MATRIX.md](../LISTENER-CONFORMANCE-MATRIX.md), [LISTENER-PROTOCOL.md](../LISTENER-PROTOCOL.md), [LISTENER-THREAT-MODEL.md](../LISTENER-THREAT-MODEL.md), [ADR-0016](../adr/0016-persistent-mdl-listener-architecture.md), [ADR-0017](../adr/0017-listener-protocol-and-capabilities.md), upstream issue #238.
3. **M6A.1 (`quaat/mdl-racket` `feat/m6a-listener`)**: `mdl-value->prin1-string`, `mdl/capabilities.rkt`, `mdl/listener.rkt`, `mdl/listener-protocol.rkt`, upstream tests + full `make test-racket` verification.
4. **M6A.2 (`packages/mdl-runtime` + `packages/vscode-mdl`)**: Framed transport, `MdlListenerSession` lifecycle state machine, session manager (1 per workspace root, bounded buffers/queues), VS Code listener Pseudoterminal + commands (`mdl.startListener`, `mdl.showListener`, `mdl.evaluateSelection`, `mdl.evaluateCurrentForm`, `mdl.loadFileIntoListener`, `mdl.interruptEvaluation`, `mdl.resetListener`, `mdl.stopListener`).
5. **M6A.3**: Interactive example under `examples/`, docs, independent reviews of both repos, cross-platform CI + packaged VSIX tests, gates G01–G21, PRs (unmerged).

## Scope Exclusions
No DAP, breakpoints, frame inspection, automatic tasks, automatic runtime installation, cloud listeners, AI codegen, TypeScript MDL interpreter, or source-rewriting evaluation.
