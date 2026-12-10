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
| M5.2 & M6A | Stabilization (`v0.5.1` asset recovery, publish/provenance hardening) & Persistent Interactive MDL Listener (`0.6.0` / `0.7.1`) | `PASS` (merged PR #6, PR #8, PR #9; released in `v0.7.1`) | Upstream PR: `quaat/mdl-racket#239` (`84eb824`); Evidence: [M6A Report](evidence/M6A/REPORT.md) |
| M6B | Native MDL Source-Level Debugger (`0.7.0` / `0.7.1`): `mdl/debug-protocol`, `@mdl-tools/debug-adapter`, VS Code DAP integration | `PASS` (merged PR #7, PR #8, PR #9; released in `v0.7.1`) | Upstream PR: `quaat/mdl-racket#240` (`450f2ab`); Evidence: [M6B Report](evidence/M6B/REPORT.md) |
| M7.0 | Testing stabilization, CI/security hardening, ADR `0026`–`0034`, and native testing feasibility | `PASS` (merged PR #10 / `a3bec32`, `quaat/mdl-racket#241` / `e466332`) | Evidence: [M7.0 Report](evidence/M7.0/REPORT.md) |
| M7.1 | Upstream native MDL testing runtime (`mdl/test`, `mdl/test-protocol` v1.0) | `PASS` (merged `quaat/mdl-racket#242` / `fc09b27`) | Evidence: [M7.1 Acceptance](evidence/M7.1/ACCEPTANCE.md) |
| M7.2 & M7.2.1 | Shared native-testing orchestration, `mdl-test` CLI, consolidation hardening | `PASS` (merged PR #11 / `dd75a82`) | Evidence: [M7.2 Report](evidence/M7.2/REPORT.md) \| [M7.2.1 Report](evidence/M7.2.1/REPORT.md) |
| M7.2.2 | Cross-repo production hardening: release transaction safety, 9-artifact dist, allocation & parameter guards, legacy bounds, macOS `UNVERIFIED` status | `IN REVIEW` (PR #13, `quaat/mdl-racket#246`) | Evidence: [M7.2.2 Report](evidence/M7.2.2/REPORT.md) |
| M7.2.3 | Final hardening & contract closure (`F-17`–`F-22`): `-F draft=false`, release-ID ownership, monotonic deadline, aggregate output/`16 MiB` JSON bounds, upstream `#246` review | `IN REVIEW` (PR #13, `quaat/mdl-racket#246`) | Evidence: [M7.2.3 Report](evidence/M7.2.3/REPORT.md) |
| M7.3 | Native VS Code Test Explorer integration (next unmet milestone) | `NOT STARTED` | Plan: [M7.3 Test Explorer Plan](plans/M7.3-TEST-EXPLORER-PLAN.md) |
