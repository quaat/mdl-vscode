# Milestone M5 Evidence Report (`0.5.0` — Integrated MDL-Racket Developer Experience)

- **Gate Result**: `PASS` (all local and hosted CI checks green; PR merges and release tags/publication require explicit maintainer approval)
- **Branch**: `m5-runtime-integration`
- **Base Branch**: `m4-conservative-formatter` (`1ce8fef`)
- **Code-Bearing Commit**: `564353f` (implementation `59655ab` + Windows CI test fix `564353f`)
- **Target Version**: `0.5.0`

## Upstream Provenance (`sources.lock.json`)

- `mdl_docs`: `89707367b951ea79bedc71f51ab213886e0f62ce`
- `mit_zork`: `d94501340842e006791fce0757dc0043b8ec8916`
- `mdlzork`: `bdcd4a671b4707f7acad5a2e3aa3cc9f51bf19b3`
- `mdl_racket`: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`
- `mdl_websrv`: `04f6299d1b98a6536e602b0de56d96f48125470c`

## Verification Commands & Exit Statuses (at `59655ab`)

| Check | Command | Result |
| --- | --- | --- |
| Build & Bundle | `npm run build` | `PASS` (exit 0; all 9 packages + grammar) |
| Codebase Lint & Security Scan | `npm run lint:codebase` | `PASS` (exit 0; v0.5.0, 9 packages, zero forbidden APIs or raw `any`) |
| Unit, Property, Runtime & Grammar Suites | `MDL_CI_STRICT=1 npm test` | `PASS` (exit 0; includes `@mdl-tools/runtime` 6/6 with real `mdl-racket`) |
| Differential Conformance (`mdl/parser.rkt`) | `MDL_CI_STRICT=1 npm run test:differential` | `PASS` (exit 0; `0 MISMATCH` across 108 corpus + 312 manual blocks) |
| Formatter Corpus & Manual Conformance | `MDL_CI_STRICT=1 MDL_FORMATTER_REQUIRE_RACKET=1 node scripts/verify-formatter-corpus.mjs` | `PASS` (exit 0; 88 AST pairs compared, `0` mismatches) |
| 5 Examples + `mdl_websrv` Check | `MDL_CI_STRICT=1 node scripts/verify-examples.mjs` | `PASS` (exit 0; Racket `v9.3 [cs]` + pinned `mdl_racket`) |
| Performance Benchmarks | `node --expose-gc scripts/bench-m4.mjs` | `PASS` (exit 0; all 5 p95 budgets met) |
| Packaging & Tarball Smoke Tests | `npm run package && node scripts/smoke-lint-pkg.mjs && node scripts/smoke-lsp-pkg.mjs && node scripts/smoke-fmt-pkg.mjs && node scripts/verify-package-contents.mjs && node scripts/test-release-guards.mjs` | `PASS` (exit 0) |
| Packaged VSIX Runtime & Restricted Mode (`1.90.2` + `1.96.4`) | `node scripts/smoke-vsix.mjs && VSCODE_TEST_VERSION=1.96.4 node scripts/smoke-vsix.mjs` | `PASS` (exit 0 on both `1.90.2` and `1.96.4`) |
| VS Code Integration (`1.90.2` + Restricted Mode) | `npm run test:integration` | `PASS` (exit 0; 7/7 + Restricted Mode execution refusal) |

## `0.5.0` Candidate Artifacts (`dist/SHA256SUMS`)

```text
efaee5882e3680bed329dde31ac01c9df1540acb33ca4758abf5a1c44790b55e  mdl-language-0.5.0.vsix
560dce025825a6e886afdbf8df9d6455c6f1faf13e8daed7325d92fe4450807a  mdl-tools-lint-0.5.0.tgz
51a3600bb293da4e8fefb4cd8a8c26a7636ddd2465f7c23d58b9ca902f9fa0f6  mdl-tools-language-server-0.5.0.tgz
44bfd80768c52e631863488bd0ed34a97e0e411c0b38033d2b3b32a65b9e36d6  mdl-tools-formatter-0.5.0.tgz
```

## Hosted CI Verification (PR #3)

- **PR #3**: <https://github.com/quaat/mdl-vscode/pull/3> (`m5-runtime-integration` -> `m4-conservative-formatter`, code-bearing commit `564353f`)
- **CI (Ubuntu 24.04 Node 20/22 + Packaged VSIX Runtime & Restricted Mode, Windows Server 2022 Node 22, macOS 15 Node 22)**: `PASS` — <https://github.com/quaat/mdl-vscode/actions/runs/47359256637>
- **Differential Conformance (Racket `8.10-bc`, `MDL_CI_STRICT=1`, `MDL_FORMATTER_REQUIRE_RACKET=1`, 108 corpus + 312 manual blocks)**: `PASS` — <https://github.com/quaat/mdl-vscode/actions/runs/47359256492>
- **MDL Lint Example**: `PASS` — <https://github.com/quaat/mdl-vscode/actions/runs/47359256605>

## Sub-Reports & Guides

- [Runtime Compatibility Matrix](RUNTIME-COMPATIBILITY.md)
- [Security Verification](SECURITY-VERIFICATION.md)
- [Independent Adversarial Review](INDEPENDENT-REVIEW.md)
- [Running MDL in VS Code](../../RUNNING-MDL.md)
- [Testing MDL in VS Code](../../TESTING-MDL.md)
- [M6 Debugger & REPL Feasibility Report](../../M6-DEBUGGER-FEASIBILITY.md)
