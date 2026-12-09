# M6B & `v0.7.1` Final Acceptance Supplement

- **Date**: 2026-12-09
- **Supersedes / Supplements**: [REPORT.md](REPORT.md) and [REVIEW.md](REVIEW.md) (preserved intact for historical traceability)
- **Context**: `v0.7.0` (`5c25ad96f84dd19989100b34f76cc43d0d212ece`) release workflow (`48264017552`) was cancelled due to an intermittent Racket CS listener deadlock, producing zero release artifacts. PR #8 (`3c3ebd5c64a7720c7a5ee41e2c1c09204d59a3`) resolved the deadlock, upstream `mdl-racket` PRs #239 and #240 were merged to `main`, and PR #9 (`3b52d9b47de3d743955a5ee41e2c1c09204d59a3`) completed the `v0.7.1` production release.

## 1. Accepted Revisions

| Component | Repository | Accepted Revision |
|---|---|---|
| `mdl-vscode` `main` (PR #9) | `quaat/mdl-vscode` | `3b52d9b47de3d743955a5ee41e2c1c09204d59a3` |
| `mdl-racket` listener (PR #239) | `quaat/mdl-racket` | `84eb824096458d48a071c5ed8888b5506e86384b` |
| `mdl-racket` debugger (PR #240) | `quaat/mdl-racket` | `450f2ab5e72d3489e0b27ecdb3cddc183b02a7ee` |
| Reader oracle (`sources.lock.json`) | `quaat/mdl-racket` | `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` |

## 2. Hosted Verification & Published Release (`v0.7.1`)

- **Release Tag**: `v0.7.1` -> `3b52d9b47de3d743955a5ee41e2c1c09204d59a3`
- **Main CI**: https://github.com/quaat/mdl-vscode/actions/runs/48321724593 (`success`)
- **Differential Conformance**: https://github.com/quaat/mdl-vscode/actions/runs/48321724763 (`success`)
- **Release Workflow**: https://github.com/quaat/mdl-vscode/actions/runs/48322477097 (`success` across all 8 mandatory jobs: `validate-tag`, `test-matrix`, `differential`, `real-runtime`, `real-listener`, `real-debugger`, `package-and-verify`, `publish-release`)
- **GitHub Release**: https://github.com/quaat/mdl-vscode/releases/tag/v0.7.1
- **Direct VSIX**: https://github.com/quaat/mdl-vscode/releases/download/v0.7.1/mdl-language-0.7.1.vsix

## 3. Verified Published Artifacts (`SHA256SUMS`)

| Artifact | Size (bytes) | SHA-256 |
|---|---:|---|
| `mdl-language-0.7.1.vsix` | 435,244 | `c0e1452a2df156f09f9dcd60054bb8695e40bcd32a209a14fbf1f427a160f8ad` |
| `mdl-tools-lint-0.7.1.tgz` | 74,632 | `490f8dd10061f22f363b4484187c0b9b92edb82fad32bbbe3a138001212de08a` |
| `mdl-tools-language-server-0.7.1.tgz` | 148,958 | `cc3fc842953d71910cf5ddea1e3fc5de4f53e8d52c3a98e17016292ac401f129` |
| `mdl-tools-formatter-0.7.1.tgz` | 95,632 | `d173641fb5cb10f390dee5bb21be59f410988b6c642a1f780bbaa5db7d88ecd` |
| `PROVENANCE.json` | 3,382 | `19f380085cd5335a9fce66025384c3b6033cbf6d7ef854ad2b30ff78fefc6d3d` |
| `SHA256SUMS` | 461 | Verified via `sha256sum -c SHA256SUMS` (all `OK`) |

## 4. Compatibility Matrix & Known Limitations

- Verified on Ubuntu 24.04 (`Racket 8.10 BC`, `Racket 8.14 CS`, VS Code `1.90.2` & `1.96.4`), Windows 2022 (`Racket 8.14 CS`), and maintainer local Racket `7.9 BC` / `9.3 CS`. See [COMPATIBILITY-MATRIX.md](../../COMPATIBILITY-MATRIX.md).
- Known limitations retained: `macos-15` CI runners disabled due to 15-minute GitHub provisioning timeouts; legacy Test Explorer executes at file granularity (stabilized in M7.0); no Marketplace/npm publication without maintainer authorization; `v0.7.0` tag retained for historical traceability.
