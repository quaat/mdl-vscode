# ADR-0017: Listener Protocol & Capability Contract

## Status
Accepted (M6A — `0.6.0`)

## Context
Interactive evaluation needs structured distinction between program `OUTCHAN` output, `PRIN1`-formatted evaluation results, diagnostics, interactive stdin requests, and interrupt/shutdown control without parsing unstructured terminal text.

## Decision
1. **Length-Prefixed UTF-8 JSON Framing (`1.0`)**: Communicate over stdio using `Content-Length: <bytes>\r\n\r\n<JSON>` frames, bounded at `4 MiB` per frame, `1 MiB` per request, `16` queued evaluations, and `1 MiB` retained output per request.
2. **Capability Reporting (`mdl/capabilities.rkt`)**: Expose machine-readable capabilities (`packageVersion`, `racketVersion`, `racketVm`, `protocolVersions`, `persistentSession`, `supportedLoadModes`, `structuredResults`, `structuredDiagnostics`, `interruptSupported`, `programInputSupported`) via `racket -l mdl/capabilities` and `initialize`. Older `mdl-racket` checkouts without `mdl/capabilities` or `mdl/listener-protocol` produce actionable upgrade diagnostics.
3. **Output Stream Isolation**: `mdl/listener-protocol.rkt` captures `OUTCHAN` and Racket stdout/stderr into framed `output` events so arbitrary program output can never inject control messages.
