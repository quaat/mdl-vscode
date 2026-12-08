# MDL Native Debugging Protocol Specification (`1.0`)

## Transport & Limits (`mdl/debug-protocol.rkt`)
- **Transport**: Local `stdin`/`stdout` `Content-Length` UTF-8 JSON stdio framing (`shell: false`, no network sockets).
- **Limits**: `MAX_HEADER_BYTES = 16 KiB`, `MAX_REQUEST_BYTES = 1 MiB`, `MAX_FRAME_BYTES = 4 MiB`, `MAX_STRING_VALUE_BYTES = 64 KiB`, `MAX_PAGE_ITEMS = 100`.
- **Break-Safety & UTF-8**: All protocol writes run under `(parameterize-break #f ...)` with semaphore mutual exclusion; stdout/stderr ports use incremental UTF-8 decoding (`split-complete-utf8`).

## Requests (Adapter -> Runtime)
1. `initialize`: `{ id, op: "initialize", protocolVersion: "1.0" }` -> `{ protocolVersion: "1.0", capabilities }`
2. `launch`: `{ id, op: "launch", mode: "lang-mdl" | "fload-loader", entryFile, rootDir, stopOnEntry?: boolean }`
3. `setBreakpoints`: `{ id, op: "setBreakpoints", source, lines: number[] }` -> `{ breakpoints: [{ line, verified, status: "verified" | "relocated" | "pending" | "unverified", message? }] }`
4. `configurationDone`: `{ id, op: "configurationDone" }` -> starts execution on worker thread
5. `continue` / `pause` / `stepIn` / `stepOver` / `stepOut` / `terminate`
6. `stackTrace`: `{ id, op: "stackTrace", startFrame?: number, levels?: number }` -> `{ frames: [{ id, name, kind, source?, line?, column?, attribution }], totalFrames }`
7. `scopes`: `{ id, op: "scopes", frameId }` -> `{ scopes: [{ name: "Locals" | "Globals" | "OBLISTs", variablesReference, expensive }] }`
8. `variables`: `{ id, op: "variables", variablesReference, start?: number, count?: number }` -> `{ variables: [{ name, value, type, variablesReference }] }` (side-effect-free; generation-scoped handles invalidated on resume!)
9. `inputResponse` (runtime protocol op, not wired in `MdlDebugClient` / `@mdl-tools/debug-adapter` for `0.7.0`)

## Events (Runtime -> Adapter)
- `initialized`, `stopped` (`reason: "entry" | "breakpoint" | "step" | "pause" | "exception"`), `continued`, `output` (`stream: "stdout" | "stderr"`, `text`), `breakpoint` (pending -> verified/relocated on `FLOAD`), `exited` (`exitCode`), `terminated`.
