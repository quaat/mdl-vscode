# M6A Runtime Compatibility Matrix

| Feature | `mdl-racket` `f17e7b9` (M5 baseline) | `mdl-racket` `d53abe7` (PR #239, M6A.1) |
| :--- | :--- | :--- |
| `#lang mdl` file execution (`mdl.runCurrentFile`) | Supported | Supported |
| Historical `FLOAD` execution (`mdl.runCurrentFile` / `mdl.runProject`) | Supported | Supported |
| `racket -l mdl/capabilities` | Not present (`listenerSupported: false`) | Returns JSON `protocolVersions: ["1.0"]`, `persistentSession: true` |
| `racket -l mdl/listener-protocol` | Fails with missing module; `MdlListenerSession` raises `MdlListenerCompatibilityError` | Supported (`initialize`, `capabilities`, `evaluate`, `load`, `interrupt`, `inputResponse`, `shutdown`) |
| `mdl.loadFileIntoListener` on `.mud` / historical `.mdl` | N/A | Supported (root-confined, symlink-safe) |
| `mdl.loadFileIntoListener` on `#lang mdl` module | N/A | Explicit `UNSUPPORTED_MODE` diagnostic (per ADR-0016) |
| `mdl.evaluateCurrentForm` with custom `READ-TABLE` / `PARSE-TABLE` | N/A | Conservative refusal (`READER_CUSTOMIZATION`); directs user to `mdl.evaluateSelection` |
