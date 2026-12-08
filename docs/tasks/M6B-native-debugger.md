# Task M6B — Native MDL Source-Level Debugger (`0.7.0`)

- **Branch (`mdl-vscode`)**: `m6b-native-debugger` (based on `m6a-interactive-listener` `c5e3521`)
- **Upstream Worktree (`mdl-racket`)**: `.cache/m6b-worktree` on `feat/m6b-debugger` (based on `feat/m6a-listener` `9f97803`)
- **Target Version**: `0.7.0`

## Stages
- **M6B.0**: ADRs `0018`–`0025`, [DEBUGGER-CONFORMANCE-MATRIX.md](../DEBUGGER-CONFORMANCE-MATRIX.md), [DEBUGGER-PROTOCOL.md](../DEBUGGER-PROTOCOL.md).
- **M6B.1**: Source-location preservation (`mdl-source-loc` + attribution categories) in `mdl/parser.rkt`, `mdl/compiler.rkt`, `mdl/loader.rkt`, `mdl/runtime/core.rkt`.
- **M6B.2**: Native runtime debugging hooks, `mdl-debug-frame` activation stack, side-effect-free bounded inspection, line breakpoints, stepping, and `mdl/debug-protocol.rkt`.
- **M6B.3**: `packages/mdl-debug-adapter` (`@mdl-tools/debug-adapter`) DAP implementation + real `mdl-racket` protocol tests.
- **M6B.4**: VS Code `mdl` debug configuration provider, `DebugAdapterDescriptorFactory`, Restricted Mode enforcement, saved-source checks, and `examples/07-debugger/`.
- **M6B.5**: Gates G01–G27, docs, independent reviews, VSIX packaging & CI, PRs (unmerged).
