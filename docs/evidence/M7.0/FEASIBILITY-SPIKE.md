# M7.0 Native Testing Feasibility Spike Evidence (`exp/m7.0-native-testing-spike`)

- **Date**: 2026-12-09
- **Experimental Branch**: `quaat/mdl-racket` `exp/m7.0-native-testing-spike` (branched from `450f2ab5e72d3489e0b27ecdb3cddc183b02a7ee`, **not merged** into `main`)
- **Racket Runtime**: `Welcome to Racket v9.3 [cs]` (Linux x86_64)
- **Spike Files**:
  - `mdl/exp-test-spike.rkt`
  - `tests/exp_m70_spike_fixture.mdl`
  - `tests/exp_m70_spike_debug_entry.mdl`
  - `scripts/run_m70_spike.mjs`

## 1. Reproducible Command

```bash
node /path/to/mdl-racket-m70-exp/scripts/run_m70_spike.mjs
```

## 2. Gate Results (`P01`–`P08`)

| Gate | Requirement | Result | Observed Evidence |
|---|---|---|---|
| **P01** (E1) | Two ordinary compiled zero-arg test functions register without executing bodies | **PASS** | `--list` registered 7 tests (`TEST-ALPHA`, `TEST-BETA`, ...); `SENTINEL-ALPHA = 0`, `SENTINEL-BETA = 0` |
| **P02** (E2) | Only the selected test body executes, proven with observable sentinels | **PASS** | `--test TEST-ALPHA` executed `TEST-ALPHA` once (`SENTINEL-ALPHA = 1`, `SENTINEL-BETA = 0`) |
| **P03** (E3) | Assertion and host-error outcomes contained; subsequent tests continue | **PASS** | `TEST-FAIL-ASSERT` -> `status: "failed"` (`expected: "5"`, `actual: "4"`); `TEST-HOST-ERR` (`</ 1 0>`) -> `status: "error"`; `TEST-BETA` -> `status: "passed"` |
| **P04** (E4) | Structured `Content-Length` framed result; ordinary stdout cannot forge result frame | **PASS** | `<PRINC "Content-Length: 999\r\n\r\n{\"event\":\"testResult\",\"status\":\"spoofed\"}\n">` remained inside `capturedStdout`; `FrameParser` received 1 valid `testResult` frame (`requestId: "e2-alpha"`) |
| **P05** (E5) | Fresh-process isolation and bounded termination of hang | **PASS** | `TEST-MUTATE-GLOBAL` (`SETG LEAKED-GLOBAL 12345`) did not leak into `TEST-CHECK-CLEAN-GLOBAL` (`GASSIGNED?` false); `TEST-HANG` (`<REPEAT () T>`) killed at 404.3ms (`timedOut: true`) |
| **P06** (E6) | Selected-test debugging feasibility via existing `mdl/debug-protocol` | **PASS** | Breakpoint hit inside `TEST-ALPHA` (`TEST-ALPHA@L7`), `stepIn` reached helper `DOUBLE-IT@L4`, `Locals` reported `X = 21` (`FIX`), `continue` exited cleanly (`exitCode = 0`) |
| **P07** (E7) | Startup and representative suite cost measured (>= 20 repetitions) | **PASS** | Cold 1-test: `1174.3ms`; Warm 1-test (20 runs): median `1207.8ms`, p95 `1432.1ms`, max `1432.1ms`; estimated sequential 10-test: `12.1s`, 50-test: `60.4s` |
| **P08** | ADRs identify required production architecture | **PASS** | ADRs `0026`–`0034` authored and grounded in E1–E7 evidence |

## 3. Debugging Feasibility Assessment (E6)

- **Feasible without compiler changes**: `mdl/debug.rkt` already instruments compiled zero-argument MDL functions (`TEST-ALPHA`), supports line breakpoints, `stepIn` into helper functions (`DOUBLE-IT`), and `Locals` inspection (`X = 21`).
- **Required production work for `0.8.1`**: Extend `mdl/debug-protocol` `launch` with `{ mode: "test", testName: "<name>" }` so the debugger invokes only the selected registered test function rather than executing the file's top-level runner.

## 4. Startup & Suite Performance Measurements (E7)

- **Cold 1-test fresh process**: `1174.3ms` total (`0ms` internal test execution)
- **Warm 1-test fresh process (n = 20)**:
  - Median: `1207.8ms`
  - p95: `1432.1ms`
  - Max: `1432.1ms`
- **Sequential suite estimates**:
  - 1 test: ~`1.2s`
  - 10 tests: ~`12.1s`
  - 50 tests: ~`60.4s`
- **Assessment**: Fresh-process isolation is viable for `0.8.0` sequential execution on typical MDL test suites; parallel worker pools can be evaluated post-`0.8.0` if larger suites require lower wall-clock latency.

## 5. Corrected E5/E6 Evidence Supplement (M7.0 Acceptance Correction)

The initial `8bc0148` spike killed `TEST-HANG` 400 ms after process spawn (before ~1.2 s runtime initialization) and waited a fixed 400 ms after `continueExecution()` in E6. Additionally, `<REPEAT () T>` exited early with `mdl-with-prog-activation: PROG or REPEAT requires a body expression` rather than looping.

On updated `exp/m7.0-native-testing-spike`:
- **E5 (`TEST-HANG` as `<REPEAT () <+ 1 1>>`)**: `mdl/exp-test-spike.rkt` emitted `{"event":"testStarted","requestId":"e5-hang","testId":"TEST-HANG"}` after initialization and registration completed; `run_m70_spike.mjs` started its 250 ms body deadline upon receiving `testStarted`, killed the running loop (`SIGKILL`) after `254.9 ms` inside the test body (`total=1478.7 ms`), and confirmed `close`/exit.
- **E6 (`exp_m70_spike_debug_entry.mdl`)**: After `continueExecution()`, `run_m70_spike.mjs` awaited the actual `exited` protocol event (`exitCode = 0`) instead of sleeping 400 ms.

