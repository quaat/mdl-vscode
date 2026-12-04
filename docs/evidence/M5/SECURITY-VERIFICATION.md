# M5 Security Verification Evidence (`ADR-0014`)

| Security Control | Mechanism | Verification | Status |
| --- | --- | --- | --- |
| Restricted Mode (no unauthorized execution) | `untrustedWorkspaces.supported: "limited"`, `assertTrustedLocalExecution()` before any probe/run/test/task | `restricted.test.ts` invokes `mdl.checkRuntime`, `mdl.runCurrentFile`, `mdl.stopExecution` with `isTrusted=false` | `PASS` |
| Static packages free of process/network/eval APIs | `scripts/lint-codebase.mjs` allows `node:child_process` ONLY in `packages/mdl-runtime/src/`, forbids `shell: true`, `vm`, `eval`, `new Function`, `worker_threads`, network modules | `npm run lint:codebase` + `vscode-mdl/test/unit.test.ts` | `PASS` |
| No executable substitution via workspace | `mdl.runtime.racketPath` & `mdl.runtime.mdlRacketPath` read strictly from `inspect(...).globalValue`; `mdl.project.json` rejects `racketPath` | `workspace.test.ts` + `runtimeController.ts` | `PASS` |
| No shell interpolation / argument injection | `child_process.spawn(..., { shell: false })`, `vscode.ProcessExecution`, `FLOAD_LOADER_DRIVER` passes paths via `current-command-line-arguments` | `runtime.test.ts` (spaces, `$(...)`, `;`, quotes) | `PASS` |
| Env hijacking prevention | `FORBIDDEN_PROJECT_ENV_KEYS` (`PATH`, `LD_PRELOAD`, `DYLD_INSERT_LIBRARIES`, `PLTCOLLECTS`, etc.) rejected in `validateProjectConfig` and stripped in `buildSafeSpawnEnv` | `workspace.test.ts` + `runtime.test.ts` | `PASS` |
| Bounded output & timeouts | `DEFAULT_MAX_OUTPUT_BYTES = 1 MiB`, `DEFAULT_PROBE_TIMEOUT_MS = 10s`, `DEFAULT_TEST_TIMEOUT_MS = 30s` | `runtime.test.ts` | `PASS` |
| Static test discovery without evaluation | `discoverTestsStatic` uses `@mdl-tools/syntax` (`parse`) only | `runtime.test.ts` + `verify-examples.mjs` | `PASS` |
