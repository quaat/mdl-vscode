# M3 Acceptance Report — Workspace Intelligence & Language Server (`v0.3.0`)

- **Status**: `PASS` (local verification complete; hosted CI runs recorded below)
- **Target Version**: `0.3.0`
- **Baseline Commit**: `399b56c951c1671bb572b647a697d483fd8a5137`
- **Node.js**: `v25.9.0` (`linux/x64`) · **Racket**: `v9.3 [cs]`
- **Pinned Corpora**: `sources.lock.json` (`mdl_docs` `89707367`, `mdl_racket` `f17e7b9a`, `mdlzork` `b267d397`, `mit_zork` `37691b9c`, `mdl_websrv` `04f6299d`)

## Verification Summary

| Gate | Command | Result | Details |
| --- | --- | --- | --- |
| Clean Build | `rm -rf packages/*/dist packages/*/out && npm run build` | `PASS` | Topological build across all 7 packages + TextMate grammar |
| Unit & Protocol Tests | `MDL_CI_STRICT=1 npm test` | `PASS` | 62 unit/protocol tests across 7 packages + grammar freshness + 108/108 corpus balanced |
| False-Positive Gate | `MDL_CI_STRICT=1 node scripts/measure-false-positives.mjs` | `PASS` | 108 valid historical files: `totalErrors=0`, `totalWarnings=6` (`MDL-DYN-002`) |
| Differential Conformance | `MDL_CI_STRICT=1 npm run test:differential` | `PASS` | 108 corpus files (`0 MISMATCH`), 312 reader-valid manual blocks (`0 MISMATCH`) |
| VS Code Electron + Restricted Mode | `npm run test:integration` | `PASS` | 7/7 Electron tests (incl. LSP hover, completion, def, refs, symbols, semantic tokens, CLI parity) + Restricted Mode (`isTrusted=false`) |
| VSIX Package & Smoke | `npm run package && node scripts/smoke-vsix.mjs` | `PASS` | `dist/mdl-language-0.3.0.vsix` (`quaat.mdl-language@0.3.0`, SHA-256 `db6e80938709e152cc6de424cdc039adb9b767793334dcffaaff6f9a6993b690`) |
| Standalone `@mdl-tools/lint` Smoke | `node scripts/smoke-lint-pkg.mjs` | `PASS` | `dist/mdl-tools-lint-0.3.0.tgz` (SHA-256 `76a3ede404e9f29d0d994616e689a50d192e83ba2b4f14ae8043350d72ea6b2c`) |
| Standalone `@mdl-tools/language-server` Smoke | `node scripts/smoke-lsp-pkg.mjs` | `PASS` | `dist/mdl-tools-language-server-0.3.0.tgz` (SHA-256 `214830c2834ed2edc6e8cfc6f80d4c179009f6237184c1a38a57929538363fdb`) |
| Performance & Memory | `node scripts/bench-m3.mjs` | `PASS` | [M3 Performance](PERFORMANCE.md) (`p50`/`p95`/`max` + peak RSS `141.7 MiB`) |
| Independent Review | Fresh read-only `research` subagent (`806f8bbb`) | `PASS` | [Independent Review](INDEPENDENT-REVIEW.md): 0 Critical, 0 High remaining |

## Hosted CI Runs

- **CI (Ubuntu 24.04 Node 20 & 22, Windows 2022 Node 22, macOS 15 Node 22)**: `https://github.com/quaat/mdl-vscode/actions/runs/47291624706` (`success` on `54dc3249d037683f5199613d2b5cd682f3018c43`)
- **Differential Conformance (`MDL_CI_STRICT=1`, Racket 8.10 BC)**: `https://github.com/quaat/mdl-vscode/actions/runs/47291624646` (`success` on `54dc3249d037683f5199613d2b5cd682f3018c43`)
