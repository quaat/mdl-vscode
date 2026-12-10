# Standalone `mdl-test` CLI & Reporting Specification

## 1. Installation (Independent of VS Code)

Install `@mdl-tools/test` from a release tarball (`mdl-tools-test-<version>.tgz`) or workspace:

```bash
npm install -g ./mdl-tools-test-0.7.1.tgz
mdl-test --version
```

Requires Node.js `>= 20.0.0` and an installed MDL-Racket runtime (`racket` with `testSupported: true`, protocol `1.0`).

## 2. Discovery Modes (`--list`)

- `mdl-test --list` (default `--list-mode static`): parses `.mdl`/`.mud` files using `@mdl-tools/syntax` without executing MDL code or invoking Racket. Recognizes `<TEST-REGISTER "name" ...>`, `<DEFINE TEST-... () ...>`, and legacy `<DEFTEST "name" ...>` candidates.
- `mdl-test --list --list-mode runtime`: invokes `mdl/test-protocol` (`listTests`) in a fresh Racket subprocess per file. **Warning**: `listTests` loads and executes top-level file initialization code; it is **not** side-effect-free.

## 3. Native vs Legacy Mode

- `mdl.project.json` defaults to `"testFramework": "legacy-markers"`.
- Opt in to native mode via `"testFramework": "native"` in `mdl.project.json` or `--framework native`.
- Legacy mode (`--framework legacy`) executes whole files and parses `MDL-TEST-PASS` / `MDL-TEST-FAIL` / `MDL-TEST-SKIP` / `MDL-TEST-V2` markers; unselected tests in the same file are **not** isolated. If a whole-file run exits non-zero, times out, is cancelled, emits malformed/duplicate markers, truncates output, or fails an unselected sibling test, an explicit file-level outcome (`<file:...>`) is emitted so the suite never falsely passes even when selected child markers pass. Explicitly requested `--name` tests that are not discovered or reported emit explicit `missing` outcomes.

## 4. Reporters & Bounds

- `--reporter console` (default): human-readable, color-independent output with status, test name, relative file/line, duration, and bounded failure/expected/actual details (`output: [omitted]` when aggregate limits omit output on a failing/non-passing outcome).
- `--reporter json`: versioned JSON report (`schemaVersion: 1`) containing `framework`, `suiteId`, `workspaceRoot`, `protocolVersion`, `runtime`, `inventory`, `outcomes`, `summary`, `completeness`, `abortedByCancellation`, `abortedByInfrastructure`, and `exitCode`. Guaranteed `<= 16 MiB` (`MAX_SERIALIZED_REPORT_BYTES`) via progressive compaction; if even stripped outcomes exceed the ceiling, `mdl-test` emits a machine-readable `REPORT_SIZE_LIMIT_EXCEEDED` JSON payload and exits `3`.
- `--reporter junit`: ADR-0034 `java-junit` XML compatible with Jenkins JUnit Plugin and `dorny/test-reporter` (`classname` = workspace-relative file, `name` = test name, `<failure>`, `<error type="...">`, `<skipped>`, `<system-out>`/`<system-err>` emitted whenever non-empty including on passing tests, XML 1.0 character sanitization). Verified by `scripts/verify-junit-consumer.mjs` using Python `xml.etree.ElementTree`.
- Aggregate output retention (`DEFAULT_MAX_SUITE_OUTPUT_BYTES = 4 MiB`, hard ceiling `8 MiB`) caps retained stdout/stderr across suite outcomes and explicitly distinguishes empty output (`stdout == ""`, `!outputTruncated`, `!outputOmitted`), truncated output (`outputTruncated: true`), and omitted output (`outputOmitted: true`).
- `--suite-timeout <ms>`: enforces a shared monotonic deadline across runtime probing, file discovery, and native/legacy test execution (never starting new subprocesses after expiration), while retaining a separately bounded cleanup grace period (`cleanupTimeoutMs`). Synchronous project loading and static file discovery are governed by admission limits (`maxFiles`, `maxDirEntries`, `maxDepth`, `maxFileSizeBytes`).

## 5. Exit Codes (ADR-0034)

Precedence: `2 > 3 > 1 > 0`.

- `0`: All selected tests passed (or all skipped unless `--strict-skipped`) and discovery is complete.
- `1`: Test failure, runtime/load/quit error, timeout, missing/stale test, truncated/incomplete discovery (`--allow-empty` never overrides incomplete discovery), or empty suite (unless `--allow-empty`).
- `2`: Invalid CLI arguments (including timeouts outside `1..3_600_000` ms) or invalid `mdl.project.json`.
- `3`: Missing/incompatible runtime (`testSupported !== true`), I/O or UTF-8 encoding error, `REPORT_SIZE_LIMIT_EXCEEDED`, `SIGINT`/`SIGTERM` cancellation, or protocol/infrastructure/cleanup failure.

## 6. Consistency Model & Limitations

- Host-side entry-file SHA-256 and runtime `registrationIndex` verification detect entry-file edits/deletions and registration-order shifts between `listTests` and `runTest` (`stale-plan`).
- This does **not** snapshot `FLOAD`ed dependencies, eliminate TOCTOU between host hashing and runtime loading, or isolate dynamic registrations or external filesystem/network state.
