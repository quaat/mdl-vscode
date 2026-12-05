# M5 Security Verification Evidence (`ADR-0014`)

| Security Control | Mechanism | Verification | Status |
| --- | --- | --- | --- |
| Restricted Mode (no unauthorized execution) | `untrustedWorkspaces.supported: "limited"`, `assertTrustedLocalExecution()` at command entry AND immediately before spawn inside `terminal.ts` (`pty.open()`) and `testing.ts` (`runTestProfile`) | `restricted.test.ts` asserts `undefined` return on `mdl.checkRuntime`, `mdl.runCurrentFile`, `mdl.runProject` with `isTrusted=false` | `PASS` |
| Invalid `mdl.project.json` refusal | All execution entry points (`mdl.runCurrentFile`, `mdl.runProject`, `runTestProfile`) refuse execution on invalid `mdl.project.json` without falling back to defaults | `suite.test.ts` proves `mdl.runCurrentFile` & `mdl.runProject` return `undefined` when `mdl.project.json` is invalid | `PASS` |
| Automatic `folderOpen` task protection | `MdlTaskProvider` deferred (`taskDefinitions` removed from `package.json`) because VS Code's public `Task` API does not expose `runOptions.runOn` | `suite.test.ts` + `packaged-vsix-runner.ts` verify `vscode.tasks.fetchTasks({ type: "mdl" })` returns `[]` | `PASS` |
| Static packages free of process/network/eval APIs | `scripts/lint-codebase.mjs` allows `node:child_process` ONLY in `packages/mdl-runtime/src/`, forbids `shell: true`, `vm`, `eval`, `new Function`, `worker_threads`, network modules, `@mdl-tools/runtime` imports in static packages | `npm run lint:codebase` + `vscode-mdl/test/unit.test.ts` | `PASS` |
| No executable substitution via workspace | `mdl.runtime.racketPath` & `mdl.runtime.mdlRacketPath` read strictly from `inspect(...).globalValue`; `resolveTrustedExecutable()` requires verified absolute paths (`X_OK` on POSIX, `.exe`/`.com` on Windows), skips `.`/relative `PATH` entries; `mdl.project.json` rejects `racketPath` | `runtime.test.ts` + `workspace.test.ts` | `PASS` |
| No shell interpolation / argument injection | `child_process.spawn(..., { shell: false })`, `FLOAD_LOADER_DRIVER` passes paths via `current-command-line-arguments` | `runtime.test.ts` (spaces, `$(...)`, `;`, quotes) | `PASS` |
| Env hijacking prevention | `FORBIDDEN_PROJECT_ENV_KEYS` (`PATH`, `PATHEXT`, `LD_PRELOAD`, `DYLD_INSERT_LIBRARIES`, `PLTCOLLECTS`, etc.) rejected in `validateProjectConfig` and stripped in `buildSafeSpawnEnv` | `workspace.test.ts` + `runtime.test.ts` | `PASS` |
| Bounded filesystem & test discovery | `readBoundedFilePrefixWithinRoot` (`O_NOFOLLOW`/`O_NONBLOCK` + canonical root check), shared 200-file / 10 MiB discovery cap across roots & open overlays | `workspace.test.ts` + `testing.ts` | `PASS` |
| Bounded output & timeouts | `DEFAULT_MAX_OUTPUT_BYTES = 1 MiB`, `DEFAULT_PROBE_TIMEOUT_MS = 30s`, `MAX_PROBE_OUTPUT_BYTES = 64 KiB`, `DEFAULT_TEST_TIMEOUT_MS = 30s`, UTF-8-safe cross-chunk truncation | `runtime.test.ts` + `subprocess.test.ts` | `PASS` |
| Static test discovery without evaluation | `discoverTestsStaticDetailed` uses `@mdl-tools/syntax` (`parse`) only | `runtime.test.ts` + `verify-examples.mjs` | `PASS` |

## Documented Security Limitations

- Workspace Trust is an authorization boundary, not an OS process sandbox.
- `uri.scheme === "file"` does not by itself prove physical locality on remote extension hosts or Windows UNC (`\\server\share`) mounts.
