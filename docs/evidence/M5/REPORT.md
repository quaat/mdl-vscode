# Milestone M5 Evidence Report (`0.5.0` — Integrated MDL-Racket Developer Experience)

- **Gate Result**: `ACCEPTED` (technical verification complete; formal maintainer acceptance granted for sequential PR #1 -> #2 -> #3 merge and `v0.5.0` GitHub Release publication)
- **Branch**: `m5-runtime-integration` (`fe6ab6c` code-bearing revision; acceptance evidence appended)
- **Base Branch**: `m4-conservative-formatter` (`c1f886d` merged into `m5-runtime-integration`)
- **PR #1 (`m3.1-production-stabilization` -> `main`)**: `7ca4ceb` (hosted CI green)
- **PR #2 (`m4-conservative-formatter` -> `m3.1-production-stabilization`)**: `c1f886d` (hosted CI 6/6 green, including `macos-15` after GC-isolated `ParseMetrics` fix)
- **PR #3 (`m5-runtime-integration`) Hosted Baseline (`15ea620` & `fe6ab6c`)**: `10/10` checks green, including all 4 `real-runtime` matrix jobs
- **Target Version**: `0.5.0`

## Upstream Provenance (`sources.lock.json`)

- `mdl_docs`: `89707367b951ea79bedc71f51ab213886e0f62ce`
- `mit_zork`: `d94501340842e006791fce0757dc0043b8ec8916`
- `mdlzork`: `bdcd4a671b4707f7acad5a2e3aa3cc9f51bf19b3`
- `mdl_racket`: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` (matches `git ls-remote https://github.com/quaat/mdl-racket HEAD`)
- `mdl_websrv`: `04f6299d1b98a6536e602b0de56d96f48125470c`

## 1. Local Verification

| Check | Command | Result |
| --- | --- | --- |
| Build & Bundle | `npm run build` | `PASS` (exit 0; all 9 packages + grammar) |
| Codebase Lint & Security Scan | `npm run lint:codebase` | `PASS` (exit 0; v0.5.0, 9 packages, zero forbidden APIs or raw `any`) |
| Unit, Property, Runtime & Grammar Suites | `MDL_CI_STRICT=1 MDL_REQUIRE_RACKET=1 npm test` | `PASS` (exit 0; `@mdl-tools/runtime` 21/21 incl. real `mdl-racket` + 13 subprocess lifecycle tests) |
| Differential Conformance (`mdl/parser.rkt`) | `MDL_CI_STRICT=1 npm run test:differential` | `PASS` (exit 0; `0 MISMATCH` across 108 corpus + 312 manual blocks) |
| Formatter Corpus & Manual Conformance | `MDL_CI_STRICT=1 MDL_FORMATTER_REQUIRE_RACKET=1 node scripts/verify-formatter-corpus.mjs` | `PASS` (exit 0; 88 AST pairs compared, `0` mismatches) |
| 5 Examples + Failing Suite + `mdl_websrv` Check | `MDL_CI_STRICT=1 MDL_REQUIRE_RACKET=1 node scripts/verify-examples.mjs` | `PASS` (exit 0; Racket `v9.3 [cs]` + pinned `mdl_racket`) |
| Performance Benchmarks | `node --expose-gc scripts/bench-m4.mjs` | `PASS` (exit 0; all 5 p95 budgets met) |
| VS Code Restricted Mode (`1.90.2`) | `WAYLAND_DISPLAY=wayland-0 MDL_REQUIRE_RACKET=1 node packages/vscode-mdl/test/run-restricted.mjs` | `PASS` (exit 0; asserts `undefined` return on `mdl.checkRuntime`, `mdl.runCurrentFile`, `mdl.runProject`) |

## 2. Packaged-Artifact Verification (`dist/SHA256SUMS`)

- **Command**: `npm run package && node scripts/smoke-lint-pkg.mjs && node scripts/smoke-lsp-pkg.mjs && node scripts/smoke-fmt-pkg.mjs && node scripts/verify-package-contents.mjs && node scripts/test-release-guards.mjs && node scripts/generate-provenance.mjs` -> `PASS` (exit 0, `sha256sum -c SHA256SUMS` OK).

```text
40512a45971ef3e6a75826e69d277fb4baaa867e6cead7383176503a57919bfc  mdl-language-0.5.0.vsix
a83204e97c6c498885959a33ed0d1aa7db700333e8eaeadd784195341beee6f7  mdl-tools-lint-0.5.0.tgz
c024cd9db7e311131d3267dfc2c07b1198aee8965b11b10ff53fbbaee4723b2e  mdl-tools-language-server-0.5.0.tgz
13dda568b3241f0c1ccd679791a68c0343321994047b9fb3e867313e09e06c55  mdl-tools-formatter-0.5.0.tgz
63ccb2e5dd6cbf3dabb07ca052154cf8c5f259c69af44e28d6f93e42709ab17a  PROVENANCE.json
```

## 3. Hosted Verification

- **PR #3 at `fe6ab6c`** (`10/10 PASS`):
  - CI (Ubuntu 20/22, Windows 2022, macOS 15 + 4 `real-runtime` matrix jobs incl. `xvfb-run -a` VS Code `test:integration` & `smoke-vsix.mjs`): <https://github.com/quaat/mdl-vscode/actions/runs/47516655637>
  - Differential Conformance (`8.10-bc`): <https://github.com/quaat/mdl-vscode/actions/runs/47516655705>
  - MDL Lint Example: <https://github.com/quaat/mdl-vscode/actions/runs/47516655522>
- **Historical PR #3 Baseline at `15ea620`** (`10/10 PASS`, preserved):
  - CI: <https://github.com/quaat/mdl-vscode/actions/runs/47401089411>
  - Differential Conformance: <https://github.com/quaat/mdl-vscode/actions/runs/47401090326>
  - MDL Lint Example: <https://github.com/quaat/mdl-vscode/actions/runs/47401092822>

## 4. Independent Review Disposition & Accepted Residual Limitations

- **Final §7 Independent Review (`fe6ab6c`)**: Codex CLI hit `401 Unauthorized` / rate limit; alternative read-only `M5 Release Readiness Reviewer` subagent reported **0 Critical, 0 High, 1 Medium, 3 Low**. Medium #1 (duplicate static `<DEFTEST>` ID collision) was resolved in `fe6ab6c`; the 3 non-blocking Low findings (POSIX `killProcessTree` `ESRCH` guard on `-pid`, conservative double-counting of open overlays in test discovery budget, and dedicated unit tests for `MAX_PROBE_OUTPUT_BYTES` / `generate-provenance.mjs`) are accepted into the post-`0.5.0` backlog.
- **Accepted Residual Limitations**:
  - Workspace Trust authorizes execution but is not an OS sandbox.
  - Remote hosts and Windows UNC `file:` paths have documented filesystem locality limitations.
  - Node.js filesystem APIs do not provide complete atomic traversal guarantees (`openat`/`O_DIRECTORY`).
  - Test Explorer executes at file granularity.
  - Automatic MDL task-provider functionality remains deferred (`taskDefinitions` omitted).
  - Screen-locked `wayland-0` bracket-navigation (`jumps to matching bracket skipping !\(` failing locally `0 !== 8` while passing under hosted CI `xvfb-run -a`) remains an environment-dependent limitation.

## 5. Technical Verification vs. Formal Maintainer Acceptance & Release Publication

1. **Technical Verification**: Completed locally and via hosted CI on `fe6ab6c` (`10/10` green) and PR #2 `c1f886d` (`6/6` green).
2. **Formal Maintainer Acceptance**: Maintainer approved PR #1 (`7ca4ceb`), PR #2 (`c1f886d`), and PR #3 (`fe6ab6c`) for sequential normal-merge consolidation into `main`.
3. **Release Publication**: Authorized for GitHub Releases (`v0.5.0`) only; npm, VS Code Marketplace, and Open VSX remain out of scope pending a separate maintainer decision.

## 6. Formal Maintainer Acceptance Checklist

- [x] PR #1 (`m3.1-production-stabilization` `7ca4ceb`) hosted CI green & maintainer-approved
- [x] PR #2 (`m4-conservative-formatter` `c1f886d`) hosted CI 6/6 green (incl. `macos-15`) & maintainer-approved
- [x] PR #3 (`m5-runtime-integration` `fe6ab6c`) hosted CI 10/10 green & maintainer-approved
- [ ] Sequential merge: PR #1 -> PR #2 -> PR #3 into `main` & `main` CI green
- [ ] Production tag `v0.5.0` pushed & GitHub Release assets verified

## Sub-Reports & Guides

- [Runtime Compatibility Matrix](RUNTIME-COMPATIBILITY.md)
- [Security Verification](SECURITY-VERIFICATION.md)
- [Independent Adversarial Review](INDEPENDENT-REVIEW.md)
- [Running MDL in VS Code](../../RUNNING-MDL.md)
- [Testing MDL in VS Code](../../TESTING-MDL.md)
- [Release Process & Recovery Guide](../../RELEASE.md)
- [0.5.0 Release Notes](../../releases/v0.5.0.md)
- [M6 Feasibility & Upstream Plan](../../M6-DEBUGGER-FEASIBILITY.md)
