# MDL Listener Runtime Capability & Protocol Specification (`1.0`)

## Transport & Framing
- **Transport**: Local `stdin`/`stdout` pipes of a single `racket [-S <mdlRacketPath>] -l mdl/listener-protocol -- <rootDir>` child process (`shell: false`). Never exposed over a network socket.
- **Framing**: LSP-style `Content-Length: <byte-length>\r\n\r\n<UTF-8 JSON payload>`.
- **Output Isolation**: Program `OUTCHAN`, `current-output-port`, and `current-error-port` are redirected to custom ports that emit framed `output` events; raw program output can never inject control frames.

## Bounds & Limits
- `MAX_FRAME_BYTES`: `4 MiB` (`4 * 1024 * 1024`)
- `MAX_REQUEST_BYTES`: `1 MiB` (`1024 * 1024`)
- `MAX_QUEUED_EVALUATIONS`: `16`
- `MAX_OUTPUT_BYTES_PER_REQUEST`: `1 MiB` (`1024 * 1024`)

## Operations (Client -> Server Requests)
All requests carry `{ "id": "<string>", "op": "<op>", ... }`.
1. `initialize`: `{ "op": "initialize", "protocolVersion": "1.0" }` -> returns `{ "protocolVersion": "1.0", "capabilities": { ... } }`.
2. `capabilities`: `{ "op": "capabilities" }` -> returns capability object.
3. `evaluate`: `{ "op": "evaluate", "source": "<mdl>", "sourceName"?: "<uri-or-path>" }` -> returns `{ "status": "ok" | "error" | "interrupted", "results": [{ "value": "<PRIN1>", "type": "<MDL-TYPE>" }], "error"?: { "stage": "...", "message": "...", "file"?: "...", "line"?: N, "column"?: N } }`.
4. `load`: `{ "op": "load", "path": "<root-relative-or-contained-path>" }` -> returns `{ "status": "ok" | "error" | "unsupported" | "interrupted", ... }`.
5. `interrupt`: `{ "op": "interrupt", "targetId"?: "<id>" }` -> interrupts active evaluation thread via `break-thread`.
6. `inputResponse`: `{ "op": "inputResponse", "data": "<string>", "eof"?: boolean }` -> feeds interactive program stdin.
7. `shutdown`: `{ "op": "shutdown" }` -> closes session and exits cleanly.

## Server -> Client Events
- `{ "event": "output", "requestId"?: "<id>", "stream": "stdout" | "stderr", "text": "<string>" }`
- `{ "event": "state", "state": "ready" | "evaluating" | "waiting-for-input" | "interrupting" | "stopped" }`
- `{ "event": "inputRequest", "requestId"?: "<id>" }`

## Error Codes
- `INVALID_FRAME`, `FRAME_TOO_LARGE`, `REQUEST_TOO_LARGE`, `UNSUPPORTED_PROTOCOL`, `UNSUPPORTED_MODE`, `READER_ERROR`, `RUNTIME_ERROR`, `INTERRUPTED`, `SESSION_CLOSED`, `QUEUE_FULL`.
