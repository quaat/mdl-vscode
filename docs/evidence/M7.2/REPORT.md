# M7.2 Acceptance Evidence Report (`feat/m7.2-native-testing-cli`)

## 1. Upstream & Governance Baselines

- **`quaat/mdl-racket#241`** (`ac69ed5`): merged (`e466332a2bf0813b67bf68c22c37281e73dd2407`)
- **`quaat/mdl-vscode#10`** (`d184263`): merged (`a3bec32d2cc455c927b1ab29eed68b45ab32e9d1`)
- **`quaat/mdl-racket#242`** (`d86d557`, 10/10 hosted checks PASS): merged (`fc09b27af2dfaac32d8c8b946606bd7bbb96c0a8`); post-merge `main` CI green.
- `AGENTS.md` updated with approved cross-repo policy; ADRs `0026`–`0034` marked **Accepted**; `runtime-compatibility.json` pins `"testing"` at `fc09b27af2dfaac32d8c8b946606bd7bbb96c0a8` (`1.0`); `sources.lock.json` reader-oracle baseline (`f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`) unchanged.

## 2. Verification & Benchmark Results

- `npm run build && npm run lint:codebase`: **PASS** (11 packages typechecked, zero forbidden APIs or raw `any`)
- `npm test`: **PASS** (all workspaces + grammar freshness + 108-file grammar corpus)
- `node scripts/test-release-guards.mjs && node scripts/test-ast-security.mjs && node scripts/test-provenance.mjs`: **PASS**
- `MDL_REQUIRE_TESTING=1` real-runtime suites (`packages/mdl-runtime` + `packages/mdl-test` against `fc09b27`): **PASS**
- `node scripts/smoke-test-pkg.mjs` (`mdl-tools-test-0.7.1.tgz` isolated install & real execution): **PASS**
- `scripts/bench-m7.2.mjs` (`mdl-test` CLI against `fc09b27`):
  - 1 test: `staticListWallMs = 56.8ms`, `cliTotalWallMs = 1077.69ms`, `reportedDurationMs = 167ms`
  - 10 tests: `staticListWallMs = 52.4ms`, `cliTotalWallMs = 2721.64ms`, `reportedDurationMs = 1799ms` (`272.16ms`/test)
  - 50 tests: `staticListWallMs = 52.17ms`, `cliTotalWallMs = 14915.03ms`, `reportedDurationMs = 13910ms` (`298.3ms`/test)

## 3. Gate Dispositions (`G01`–`G24`)

- **G01** (`M7.0` formally accepted, `AGENTS.md` amended, ADRs accepted): **PASS**
- **G02** (`M7.1` hardened & mandatory upstream CI green): **PASS**
- **G03** (Accepted upstream native-testing revision pinned in `runtime-compatibility.json`): **PASS** (`fc09b27af2dfaac32d8c8b946606bd7bbb96c0a8`)
- **G04** (Static discovery performs no execution): **PASS**
- **G05** (Runtime inventory initialization side effects documented): **PASS**
- **G06** (Exact native test selection/exclusion verified via sentinels): **PASS**
- **G07** (Structured identities & stale-plan handling): **PASS**
- **G08** (Native protocol negotiation & schema validation fail closed): **PASS**
- **G09** (Malformed frames, EOF & contradictory terminal outcomes rejected): **PASS**
- **G10** (Startup, execution, overall & cleanup deadlines enforced): **PASS**
- **G11** (Cancellation & process-tree termination verified): **PASS**
- **G12** (Deterministic native outcome aggregation): **PASS**
- **G13** (Legacy suites supported without false isolation claims): **PASS**
- **G14** (CLI configuration & argument validation verified): **PASS**
- **G15** (Human-readable console reporting verified): **PASS**
- **G16** (Versioned JSON v1 reporting verified): **PASS**
- **G17** (JUnit XML verified against ADR-0034 fixtures & escaping): **PASS**
- **G18** (Exit-code precedence & empty/skipped suite semantics): **PASS**
- **G19** (Isolated packaged CLI installation & execution): **PASS** (`smoke-test-pkg.mjs`)
- **G20** (1-, 10-, 50-test CLI performance recorded): **PASS**
- **G21** (Existing language, runtime, listener, debugger, packaging regressions green): **PASS**
- **G22** (Mandatory native-testing hosted CI `real-testing`): **PENDING** (triggered on PR push)
- **G23** (Independent review completed with 0 unresolved Critical/High): **PASS** (all 10 findings fixed & verified)
- **G24** (Documentation & `examples/08-native-testing/` accurate): **PASS**
