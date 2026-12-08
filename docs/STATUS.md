# Milestone Status

| Milestone | Description | Status | Notes |
| --- | --- | --- | --- |
| M0 | Phase 0: Investigation, architecture, conformance, security, ADRs | `PASS` | Evidence: [M0 Report](evidence/M0/REPORT.md) |
| M1 | Phase 1: `mdl-syntax`, TextMate grammar, basic VS Code extension, VSIX | `PASS` (formally accepted) | M1.1 CI green: [M1.1 Report](evidence/M1.1/REPORT.md) |
| M2 | Phase 2: Shared language intelligence (`mdl-registry`, `mdl-analysis`, `mdl-lint`) | `PASS` | v0.2.0 RC: [M2 Report](evidence/M2/REPORT.md) |
| M2.1 | Semantic stabilization: case-sensitivity, eval contexts, registry v2, strict lint | `PASS` | Evidence: [M2.1 Report](evidence/M2.1/REPORT.md) |
| M3 | Phase 3: `mdl-workspace`, `mdl-language-server` (LSP), `v0.3.0` VS Code client | `PASS` | Evidence: [M3 Report](evidence/M3/REPORT.md) |
| M3.1 | Production stabilization (`0.3.1`): unified fsPolicy, config parity, nav/semantic fixes, release pipeline | `PASS` | Evidence: [M3.1 Report](evidence/M3.1/REPORT.md) |
| M4 | Phase 4 (`0.4.0`): Conservative formatter (`@mdl-tools/formatter`, `mdl-fmt`, LSP/VS Code formatting) | `PASS` (maintainer-accepted; PR #2 `c1f886d` CI green) | Evidence: [M4 Report](evidence/M4/REPORT.md) |
| M5 | Phase 5 (`0.5.0` / `0.5.1`): Integrated MDL-Racket developer experience (`@mdl-tools/runtime`, Workspace Trust, terminal/testing, release pipeline) | `PASS` (released `v0.5.0`, `v0.5.1`) | Evidence: [M5 Report](evidence/M5/REPORT.md) |
| M5.2 & M6A | Stabilization (`v0.5.1` asset recovery, publish/provenance hardening) & Persistent Interactive MDL Listener (`0.6.0`) | `IN REVIEW` (PR #6 open) | Upstream PR: `quaat/mdl-racket#239` (`9f97803`); PR #6; Evidence: [M6A Report](evidence/M6A/REPORT.md) |
| M6B | Native MDL Source-Level Debugger (`0.7.0`): `mdl/debug-protocol`, `@mdl-tools/debug-adapter`, VS Code DAP integration | `IN REVIEW` (PR #7 open; `d5445ca` hosted CI 15 PASS / 0 FAIL / 3 macOS queue-cancelled) | Upstream PR: `quaat/mdl-racket#240` (`c2cb6a3`); PR #7 (`d5445ca`); Evidence: [M6B Report](evidence/M6B/REPORT.md) |
