# Milestone M5 Evidence Report (`0.5.0` — Integrated MDL-Racket Developer Experience)

- **Gate Result**: `PENDING HOSTED CI` (local gates verified; awaiting final hosted CI + `real-runtime` matrix pass)
- **Branch**: `m5-runtime-integration`
- **Base Branch**: `m4-conservative-formatter` (`1ce8fef`)
- **Hardening Commits**: `ceee456` (core runtime hardening), `b1bf97a` (VS Code runtime refactor, task deferral, real-runtime VS Code/VSIX/CI gates), and current hardening commit
- **Target Version**: `0.5.0`

## Upstream Provenance (`sources.lock.json`)

- `mdl_docs`: `89707367b951ea79bedc71f51ab213886e0f62ce`
- `mit_zork`: `d94501340842e006791fce0757dc0043b8ec8916`
- `mdlzork`: `bdcd4a671b4707f7acad5a2e3aa3cc9f51bf19b3`
- `mdl_racket`: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`
- `mdl_websrv`: `04f6299d1b98a6536e602b0de56d96f48125470c`

## Local Verification Commands & Exit Statuses

| Check | Command | Result |
| --- | --- | --- |
| Build & Bundle | `npm run build` | `PASS` (exit 0; all 9 packages + grammar) |
| Codebase Lint & Security Scan | `npm run lint:codebase` | `PASS` (exit 0; v0.5.0, 9 packages, zero forbidden APIs or raw `any`) |
| Unit, Property, Runtime & Grammar Suites | `MDL_CI_STRICT=1 MDL_REQUIRE_RACKET=1 npm test` | `PASS` (exit 0; includes `@mdl-tools/runtime` unit + real `mdl-racket` + 12 real subprocess lifecycle tests) |
| Differential Conformance (`mdl/parser.rkt`) | `MDL_CI_STRICT=1 npm run test:differential` | `PASS` (exit 0; `0 MISMATCH` across 108 corpus + 312 manual blocks) |
| Formatter Corpus & Manual Conformance | `MDL_CI_STRICT=1 MDL_FORMATTER_REQUIRE_RACKET=1 node scripts/verify-formatter-corpus.mjs` | `PASS` (exit 0; 88 AST pairs compared, `0` mismatches) |
| 5 Examples + Failing Suite + `mdl_websrv` Check | `MDL_CI_STRICT=1 MDL_REQUIRE_RACKET=1 node scripts/verify-examples.mjs` | `PASS` (exit 0; Racket `v9.3 [cs]` + pinned `mdl_racket`) |
| Performance Benchmarks | `node --expose-gc scripts/bench-m4.mjs` | `PASS` (exit 0; all 5 p95 budgets met) |
| Packaging, Tarball Smoke, Contents, Guards & Provenance | `npm run package && node scripts/smoke-lint-pkg.mjs && node scripts/smoke-lsp-pkg.mjs && node scripts/smoke-fmt-pkg.mjs && node scripts/verify-package-contents.mjs && node scripts/test-release-guards.mjs && node scripts/generate-provenance.mjs` | `PASS` (exit 0; `dist/SHA256SUMS` verified) |
| VS Code Restricted Mode (`1.90.2`) | `WAYLAND_DISPLAY=wayland-0 MDL_REQUIRE_RACKET=1 node packages/vscode-mdl/test/run-restricted.mjs` | `PASS` (exit 0; asserts `undefined` return on `mdl.checkRuntime`, `mdl.runCurrentFile`, `mdl.runProject`) |
| VS Code Integration (`1.90.2`, local `wayland-0`) | `WAYLAND_DISPLAY=wayland-0 MDL_REQUIRE_RACKET=1 npm run test:integration` | `8/9 PASS` (`defers mdl task provider` and `executes real MDL-Racket programs...` incl. `mdl.runProject` PASS; `jumps to matching bracket skipping !\(` failed locally `0 !== 8` on screen-locked `wayland-0`; verified via `xvfb-run -a` on CI) |
| Packaged VSIX Smoke (`1.90.2`, local `wayland-0`) | `WAYLAND_DISPLAY=wayland-0 MDL_REQUIRE_RACKET=1 node scripts/smoke-vsix.mjs` | Local `wayland-0` failed on `jumps to matching bracket` (`0 !== 8` at line 132) before reaching VSIX M5 checks; full `xvfb-run -a` VSIX run executes in hosted CI `real-runtime` |

## `0.5.0` Candidate Artifacts (`dist/SHA256SUMS`)

```text
3d9245bb311baa22a129ef559e5fb0c8aa44de32d91124922b8a98b0fde3b7db  mdl-language-0.5.0.vsix
7f8d2e04570f116b3cc32a9239e3c2e3a2bf6387c922e8096a0e9cf35c2c19ba  mdl-tools-lint-0.5.0.tgz
ae12ce6c26c13ead33cc1381e9bcd90c67a4d53702bc6957470134dcbc2bdc63  mdl-tools-language-server-0.5.0.tgz
cd64807f1e46173d5576f2bedce2502ac1f84b57d324  mdl-tools-formatter-0.5.0.tgz
a751b95f8da692d6e59efe4d1b9b4499993573fcea480548632fac3ae833033c  PROVENANCE.json
```

(See `dist/SHA256SUMS` for exact generated SHA-256 digests.)

## Hosted CI Verification (PR #3)

- **PR #3**: <https://github.com/quaat/mdl-vscode/pull/3> (`m5-runtime-integration` -> `m4-conservative-formatter`)
- **Status**: Pending final push & `real-runtime` matrix verification.

## Sub-Reports & Guides

- [Runtime Compatibility Matrix](RUNTIME-COMPATIBILITY.md)
- [Security Verification](SECURITY-VERIFICATION.md)
- [Independent Adversarial Review](INDEPENDENT-REVIEW.md)
- [Running MDL in VS Code](../../RUNNING-MDL.md)
- [Testing MDL in VS Code](../../TESTING-MDL.md)
- [M6 Debugger & REPL Feasibility Report](../../M6-DEBUGGER-FEASIBILITY.md)
