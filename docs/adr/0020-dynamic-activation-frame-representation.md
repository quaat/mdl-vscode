# ADR-0020: Dynamic Activation-Frame Representation

- **Status**: Accepted (M6B.0)
- **Context**: Historical MDL uses dynamic scoping (`LVAL` / `current-mdl-locals`) and `ACTIVATION` frames for `FUNCTION`, `PROG`, and `REPEAT` (`RETURN`, `AGAIN`, `GO`, `UNWIND`).
- **Decision**:
  - Maintain an opt-in parameter `current-mdl-debug-frames` (list of `mdl-debug-frame` structs) in `mdl/runtime/core.rkt`, bound via `parameterize` alongside `current-mdl-activations` / `current-mdl-locals` so Racket's dynamic extent automatically unwinds frames on `RETURN`, `AGAIN`, `GO`, `ERROR`, and `UNWIND`.
  - Each `mdl-debug-frame` records: `id` (unique per activation), `kind` (`'function | 'prog | 'repeat | 'top-level | 'eval | 'macro | 'read-eval`), `name` (`ATOM` pname or `#f`), `loc` (`mdl-source-loc`), and `locals-depth` (snapshot index into `current-mdl-locals`).
  - Explicitly distinguish modern IDE debugger frames from historical MDL `FRAME` values (`FRAME` / `ARGS` / `FUNCT` / `LVAL` introspection in MDL runtime is not claimed as complete historical `FRAME` parity).
- **Consequences**: Non-local control flow never leaves stale debugger frames; stack traces accurately reflect dynamic MDL call & `PROG`/`REPEAT` nesting.
