# M2.1 Acceptance Report — Semantic Stabilization

- **Status**: `PASS`
- **Baseline Commit**: `399b56c951c1671bb572b647a697d483fd8a5137`
- **Node.js**: `v25.9.0` (`linux/x64`)

## Summary of M2.1 Changes

1. **Case-sensitive semantic resolution (`@mdl-tools/registry`, `@mdl-tools/analysis`)**:
   - Removed automatic `.toUpperCase()` normalization from `getSubroutine`, `getType`, special-form dispatch (`DEFINE`, `DEFMAC`, `FUNCTION`, `PROG`, `REPEAT`, `BIND`, `SETG`, `SET`, `NEWTYPE`, `QUOTE`, `GDECL`, `MANIFEST`, `COND`, `PUT`, `LINK`, `FLOAD`), `READ-TABLE`/`PARSE-TABLE`, and `#DECL`.
   - Added explicit `findSubroutinesCaseInsensitive` and `findTypesCaseInsensitive` helpers solely for documentation/completion convenience.
2. **Conservative arity & applicability diagnostics**:
   - Downgraded `MDL-SEM-004` (arity mismatch) and `MDL-SEM-005` (non-applicable literal head) to `warning` (`certainty: "likely"`).
   - Suppressed `MDL-SEM-004` when the head name is rebound in the document (`DEFINE`/`DEFMAC`/`SETG`), `subr.arityVerification !== "verified"`, a `SEGMENT` splice is present, or `readerUncertain` is true.
   - Suppressed `MDL-SEM-005` when `APPLYTYPE`/`EVALTYPE` customization is detected.
3. **Explicit semantic evaluation contexts**:
   - Replaced `quoted: boolean` with `EvalContext` (`evaluated`, `quoted-data`, `param-spec`, `decl-syntax`, `function-body`, `fsubr-arg`, `macro-body`, `read-time`, `unknown`).
   - Executable-looking forms inside `QUOTE`, `GDECL`, `MANIFEST`, `#DECL`, and `#TYPE` are not treated as evaluated `FORM`s, while default value expressions in parameter lists (e.g. `("OPT" (X <expr>))`) are evaluated.
   - Exported `DocumentIndex` (`occurrences`, `bindingRegions`, `floadCalls`, `redefinedNames`, `hasTypeCustomization`) with exact atom name ranges.
4. **Language registry correctness (`schemaVersion: 2`)**:
   - Audited Appendix 2 `FSUBR` classification against the MDL manual, Confusion (`mdl_builtins.cpp`), and `mdl-racket` (`core.rkt`): `STACKFORM` is `FSUBR`, while `GO` and `MANIFEST` are `SUBR`s.
   - Added `metadataVerification` and `arityVerification` fields, deterministic sorted-key output, and curated descriptions + parseable examples (`scripts/registry-curated.json`) for 50 core primitives.
5. **Dictionary & configuration robustness**:
   - Used `Object.prototype.hasOwnProperty.call` / `Map` / `Set` for all source-derived keys and config validation (`KNOWN_RULE_IDS`).
   - Added regression tests for `constructor`, `toString`, `__proto__`, `hasOwnProperty`, and malformed registries.
6. **Linter CI/CD contract (`@mdl-tools/lint`)**:
   - Implemented `--strict`, `--max-file-size`, `--quiet`, `--allow-empty`, `--max-files`, `--max-total-bytes`, `--max-diagnostics`, fatal UTF-8 decoding, bounded directory traversal, and `package.json`-sourced `--version`.
   - Emitted SARIF 2.1.0 with `tool.driver.rules` and portable forward-slash relative URIs.
   - Enforced exit code `2` in `--strict` mode whenever analysis is incomplete (symlinks skipped, size/cap exceeded, truncated diagnostics).
7. **Strengthened acceptance evidence**:
   - `MDL_CI_STRICT=1 node scripts/measure-false-positives.mjs` analyzed 108 valid historical corpus files: `totalErrors=0`, `totalWarnings=6` (`MDL-DYN-002` only), `MDL-DYN-001=2085` (info).
   - `docs/evidence/M2.1/PERFORMANCE.md` records `p50`, `p95`, and `max` latencies with reference hardware (`Intel(R) Xeon(R) W-1270P CPU @ 3.80GHz`, `31.1 GiB`).

## Verification

- `npm run build && npm test`: `PASS` (56 unit tests across 5 packages, grammar freshness PASS, 108/108 corpus grammar balanced).
- `MDL_CI_STRICT=1 node scripts/measure-false-positives.mjs --update`: `PASS` (`totalErrors=0`, `totalWarnings=6`).
- `node scripts/bench-m2.mjs`: `PASS` (`docs/evidence/M2.1/PERFORMANCE.md`).
