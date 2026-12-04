# MDL Diagnostic Rule Reference

All diagnostics emitted by `@mdl-tools/syntax`, `@mdl-tools/analysis`,
`mdl-lint`, and `quaat.mdl-language` share these rule IDs, severities, and
certainty tags (`proven` | `likely` | `unknown`).

## Syntax & Resource Bounds (`@mdl-tools/syntax`)

| Code | Default Severity | Certainty | Meaning |
| --- | --- | --- | --- |
| `MDL-SYN-001` | `error` | `proven` | Unterminated string literal |
| `MDL-SYN-002` | `error` | `proven` | Unclosed container (`<`, `(`, `[`, `{`, `![`) |
| `MDL-SYN-003` | `error` | `proven` | Unexpected closing delimiter |
| `MDL-SYN-004` | `error` | `proven` | Prefix or `;` comment without an MDL object |
| `MDL-SYN-005` | `error` | `proven` | Mismatched closing delimiter |
| `MDL-SYN-006` | `warning` | `proven` | `!>` used to close a non-segment `FORM` |
| `MDL-SYN-007` | `warning` | `proven` | `!]` used to close a `VECTOR` `[` instead of `![` |
| `MDL-SYN-008` | `error` | `proven` | Unterminated backslash escape or `CHARACTER` literal |
| `MDL-LIM-001` | `warning` | `proven` | File size, token cap, or diagnostic cap exceeded |

## Semantic Rules (`@mdl-tools/analysis`)

| Code | Default Severity | Certainty | Meaning |
| --- | --- | --- | --- |
| `MDL-SEM-001` | `error` / `warning` | `proven` / `likely` | Malformed parameter `LIST` or parameter spec in `DEFINE`/`DEFMAC`/`FUNCTION`/`PROG`/`REPEAT`/`BIND` |
| `MDL-SEM-002` | `warning` | `proven` | Duplicate parameter name in argument list |
| `MDL-SEM-003` | `warning` | `proven` | Unknown argument-list modifier string |
| `MDL-SEM-004` | `warning` (M2.1; was `error`) | `likely` | Probable arity mismatch on `SUBR` with verified arity (skipped if rebound, `SEGMENT` `!` splice present, or `readerUncertain`) |
| `MDL-SEM-005` | `warning` (M2.1; was `error`) | `likely` | Non-applicable literal (`STRING` or `FLOAT`) in `FORM` head (unless `APPLYTYPE`/`EVALTYPE` customization is detected; `FIX` is applicable) |

Unresolved atom names are **never** reported as errors due to dynamic binding.

## Compatibility Rules (`mdl-racket` Profile)

| Code | Default Severity | Certainty | Meaning |
| --- | --- | --- | --- |
| `MDL-CMP-001` | `warning` | `likely` | Primitive marked `unsupported` or `divergent` in `mdl-racket` `coverage.json` |
| `MDL-CMP-002` | `warning` | `proven` | Reader divergence (`D-01` `!"c`, `D-03` `..X`) in `mdl/parser.rkt` |

## Dynamic Feature & Style Rules

| Code | Default Severity | Certainty | Meaning |
| --- | --- | --- | --- |
| `MDL-DYN-001` | `info` | `proven` | Read-time evaluation (`%` / `%%`) not evaluated statically |
| `MDL-DYN-002` | `warning` / `info` | `likely` / `proven` | Dynamic `READ-TABLE` / `PARSE-TABLE` customization or `LINK` aliasing |
| `MDL-WSP-001` | `info` | `proven` | Workspace index is partial (file, byte, or symbol limit reached) |
| `MDL-WSP-002` | `info` / `warning` | `proven` | Static `FLOAD` target is `missing`, `historical-unmapped` (`info`), or `external-blocked` (`warning`) |
| `MDL-WSP-003` | `warning` | `proven` | Invalid `mdl.project.json` configuration (using fallback defaults) |
| `MDL-STY-001` | `off` (opt-in `info`) | `proven` | `DEFINE` function without an explicit `#DECL` declaration |

## Workspace-Only Diagnostics vs CLI (`mdl-lint`)

- `MDL-WSP-001` and `MDL-WSP-002` are emitted by `@mdl-tools/workspace` and `mdl-language-server` during workspace indexing and cross-file `FLOAD` dependency resolution.
- `mdl-lint` executes single-file/directory static analysis via `@mdl-tools/analysis` and reports `MDL-SYN-*`, `MDL-LIM-001`, `MDL-SEM-*`, `MDL-CMP-*`, `MDL-DYN-*`, and `MDL-STY-001`. When `mdl-lint` encounters an invalid `mdl.project.json` (the CLI equivalent of `MDL-WSP-003`), it fails closed with exit code `2` and an actionable error message on `stderr`.
