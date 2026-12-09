# ADR-0032: Test Protocol Transport and Failure Handling

- **Status**: Accepted (2026-12-09)
- **Date**: 2026-12-09
- **Context**: Mixing test output (`PRINC`/`PRINT`) with line-based markers allows ordinary program output to forge or corrupt test results.

## Decision

1. Native test orchestration uses `Content-Length` framed UTF-8 JSON over a dedicated protocol stream, reusing `FrameParser` (`MAX_HEADER_BYTES = 16 KiB`, `MAX_FRAME_BYTES = 4 MiB`).
2. User program `output-port` (`PRINC`/`PRINT`/`CRLF`) is captured separately (forwarded as `output` events or `capturedStdout`), so program output can **never** inject or forge a `testResult` frame.
3. On any framing error (`INVALID_FRAME`, `HEADER_TOO_LARGE`, `FRAME_TOO_LARGE`), `FrameParser` fails closed without speculative resynchronization, rejects pending requests, marks the run `infrastructure-failure`, and terminates the subprocess tree.

## Consequences

- Proven in M7.0 E4: `<PRINC "Content-Length: 999\r\n\r\n{\"event\":\"testResult\",\"status\":\"spoofed\"}\n">` stayed inside `capturedStdout` and never produced a second frame.
