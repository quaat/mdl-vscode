# M1 Gate Report — Phase 1: Basic Visual Studio Code Extension

- **Gate Status**: `PASS` (local Linux gates `PASS`; CI multi-OS workflows `NOT RUN` until pushed)
- **Verified Commit**: `56a67a6` (prior to this evidence commit)
- **Upstream Pins (`sources.lock.json`)**:
  - `mdl_docs`: `89707367b951ea79bedc71f51ab213886e0f62ce`
  - `mit_zork`: `d94501340842e006791fce0757dc0043b8ec8916`
  - `mdlzork`: `bdcd4a671b4707f7acad5a2e3aa3cc9f51bf19b3`
  - `mdl_racket`: `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`
- **Tool Versions**:
  - Node.js: `v25.9.0`
  - npm: `11.17.0`
  - TypeScript: `7.0.2`
  - Racket: `Welcome to Racket v9.3 [cs].`
  - VS Code (CLI / Integration): `1.147.0` (isolated install) / `1.90.2` (`@vscode/test-cli`)

## Commands Executed and Results

| Command | Exit | Summary |
| --- | ---: | --- |
| `npm run build && npm test` | 0 | `@mdl-tools/syntax`: 20 passing (652ms); `mdl-language`: 4 passing (14ms); grammar freshness: PASS; `vscode-tmgrammar-test` (`core.mdl`): PASS; grammar corpus: 92 files tokenized (92 parser-balanced, 0 unbalanced at EOF). |
| `npm run test:differential` | 0 | Checked 92 corpus files + 756 manual blocks: `agree: 90`, `racket-error-we-diagnose: 0`, `racket-error-documented-divergence: 2` (`impl.mud` ×2, D-03 at line 427), `MISMATCH: 0`. See [`differential-summary.json`](differential-summary.json). |
| `npm run test:integration` | 0 | VS Code 1.90.2 Electron under Wayland (`--ozone-platform=wayland --disable-gpu`): 6 passing (844ms). |
| `npm run package` | 0 | Produced `dist/mdl-language-0.1.0.vsix` (11 files, 30.9 KB). SHA-256: `d2c0e14090b6377f458f49b158cb550c40fbf7eeef287c95aa12253abe822269`. |
| `code --user-data-dir <tmp> --extensions-dir <tmp> --install-extension dist/mdl-language-0.1.0.vsix && ... --list-extensions --show-versions` | 0 | Listed `quaat.mdl-language@0.1.0`. |

## M1 Acceptance Criteria Gate Table

| Criterion | Description | Status | Evidence |
| --- | --- | --- | --- |
| (a) | `npm ci && npm run build && npm test` exits 0 on Linux | `PASS` | `npm run build && npm test` exit 0 (24 Mocha tests + grammar freshness + assertion + 92-file corpus) |
| (b) | Every Phase 1 traceability row has grammar assertion and lexer/parser unit test | `PASS` | `packages/mdl-syntax/test/{lexer,parser}.test.ts`, `packages/vscode-mdl/test/grammar/core.mdl`, `scripts/test-grammar-corpus.mjs` (`#lang mdl` line 1) |
| (c) | Lossless property on 100% of corpus files and 10k `fast-check` inputs | `PASS` | 92 corpus files + 756 manual blocks + 10,000 `fast-check` runs |
| (d) | Zero uncaught exceptions and < 2 s per file on corpus and adversarial inputs | `PASS` | 1M `<` (524ms), 5 MB string, trailing `\`, `!\`, 100k unterminated strings, 65 KB random bytes, 6k nested `toRacketAst` |
| (e) | Differential test vs `mdl/parser.rkt` has 0 undocumented mismatches | `PASS` | 90 agree, 2 documented divergence (D-03), 0 MISMATCH |
| (f) | Grammar rule stack returns to root state at EOF for balanced corpus files | `PASS` | 92/92 parser-balanced corpus files returned to `ROOT_STATE` at EOF |
| (g) | VS Code integration tests pass locally on Linux | `PASS` | 6/6 passing on VS Code 1.90.2 under Wayland |
| (h) | `vsce package` produces VSIX and isolated install lists `quaat.mdl-language@0.1.0` | `PASS` | `dist/mdl-language-0.1.0.vsix` (30.9 KB, 11 files) installed & verified |
| (i) | Security tests pass (bundle scan, trust manifest, resource limits) | `PASS` | `packages/vscode-mdl/test/unit.test.ts` + `properties.test.ts` |
| (j) | GitHub Actions CI covers ubuntu, windows, macos, and differential conformance | `NOT RUN` | Workflows committed in `.github/workflows/{ci,conformance}.yml`; not pushed |

## Independent Review

See [`INDEPENDENT-REVIEW.md`](INDEPENDENT-REVIEW.md) for the independent
read-only subagent review (conversation `360a3867-0a77-4a86-a925-3434e436a210`),
its 10 findings, and their dispositions.
