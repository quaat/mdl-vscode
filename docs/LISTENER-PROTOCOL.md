# MDL Listener Runtime Capability & Protocol Specification (`1.0`)

## Transport & Framing
- **Transport**: Local `stdin`/`stdout` pipes of a single `racket [-S <mdlRacketPath>] -l mdl/listener-protocol -- <rootDir>` child process (`shell: false`). Never exposed over a network socket.
- **Framing**: LSP-style `Content-Length: <byte-length>\r\n\r\n<UTF-8 JSON payload>`.
- **Output Isolation**: Program `OUTCHAN`, `current-output-port`, and `current-error-port` are redirected to custom ports that emit framed `output` events; raw program output can never inject control frames.

## Bounds & Limits
- `MAX_HEADER_BYTES`: `16 KiB` (`16 * 1024`)
- `MAX_FRAME_BYTES`: `4 MiB` (`4 * 1024 * 1024`)
- `MAX_REQUEST_BYTES`: `1 MiB` (`1024 * 1024`)
- `MAX_RESULT_VALUE_BYTES`: `256 KiB` (`262144`)
- `MAX_PENDING_INPUT_BYTES`: `64 KiB` (`65536`)
- `MAX_QUEUED_EVALUATIONS`: `16`
- `MAX_PENDING_CONTROL_REQUESTS`: `8`
- `MAX_OUTPUT_BYTES_PER_REQUEST`: `1 MiB` (`1024 * 1024`)

## Operations (Client -> Server Requests)
All requests carry `{ "id": "<string>", "op": "<op>", ... }`.
1. `initialize`: `{ "op": "initialize", "protocolVersion": "1.0" }` -> returns `{ "protocolVersion": "1.0", "capabilities": { ... } }`.
2. `capabilities`: `{ "op": "capabilities" }` -> returns capability object.
3. `evaluate`: `{ "op": "evaluate", "source": "<mdl>", "sourceName"?: "<uri-or-path>", "sourceDescriptor"?: { "sourceName": "...", "startLine"?: N, "startColumn"?: N, "uri"?: "...", "version"?: N, "saved"?: boolean } }` -> returns `{ "status": "ok" | "error" | "interrupted", "results": [{ "value": "<PRIN1>", "type": "<MDL-TYPE>", "truncated"?: boolean }], "error"?: { "stage": "...", "code": "...", "message": "...", "file"?: "...", "line"?: N, "column"?: N } }`.
4. `load`: `{ "op": "load", "path": "<root-relative-or-contained-path>" }` -> returns `{ "status": "ok" | "error" | "unsupported" | "interrupted", ... }`.
5. `interrupt`: `{ "op": "interrupt", "targetId"?: "<id>" }` -> interrupts active evaluation thread via `break-thread`.
6. `inputResponse`: `{ "op": "inputResponse", "requestId"?: "<id>", "data": "<string>", "eof"?: boolean }` -> feeds interactive program stdin for the active evaluation (`NOT_WAITING_FOR_INPUT` when idle, `STALE_REQUEST_ID` on mismatch, `INPUT_BUFFER_FULL` over 64 KiB).
7. `shutdown`: `{ "op": "shutdown" }` -> closes session and exits cleanly.

## Server -> Client Events
- `{ "event": "output", "requestId"?: "<id>", "stream": "stdout" | "stderr", "text": "<string>" }`
- `{ "event": "state", "state": "ready" | "evaluating" | "waiting-for-input" | "interrupting" | "stopped" }`
- `{ "event": "waitingForInput", "requestId"?: "<id>" }`

## Error Codes
- `INVALID_FRAME`, `HEADER_TOO_LARGE`, `FRAME_TOO_LARGE`, `REQUEST_TOO_LARGE`, `INVALID_PROTOCOL_PAYLOAD`, `INVALID_PARAMS`, `UNSUPPORTED_PROTOCOL`, `UNSUPPORTED_MODE`, `READER_ERROR`, `COMPILER_ERROR`, `RUNTIME_ERROR`, `INTERRUPTED`, `NOT_WAITING_FOR_INPUT`, `STALE_REQUEST_ID`, `INPUT_BUFFER_FULL`, `CONTROL_QUEUE_FULL`, `SESSION_CLOSED`, `QUEUE_FULL`.
