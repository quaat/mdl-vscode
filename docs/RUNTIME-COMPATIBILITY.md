# Runtime Compatibility Reference

`quaat.mdl-language` and `mdl-lint` separate **historical MDL semantics**
(normative manual `taradinoc/mdl-docs` @ `89707367b951ea79bedc71f51ab213886e0f62ce`)
from **MDL-Racket runtime compatibility** (`quaat/mdl-racket` @
`f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`, `docs/conformance/coverage.json`).

## Runtime Status Taxonomy

Every entry in `packages/mdl-registry/data/registry.json` maps `mdl-racket`'s
`coverage.json` conservatively into one of 7 states:

| Registry Status | Meaning |
| --- | --- |
| `verified` | Full verification recorded in `mdl-racket` `coverage.json` (`VERIFIED`) |
| `partially-verified` | Partial test coverage in `mdl-racket` (`PARTIAL`) |
| `implemented-unverified` | Candidate implementation exists in `mdl-racket` (`NOT_TESTED` with candidates) |
| `divergent` | Known defect or accepted deviation (`KNOWN_DEFECT` / `ACCEPTED_DEVIATION`) |
| `unsupported` | Explicitly unsupported in `mdl-racket` (`UNSUPPORTED`) |
| `unknown` | `NOT_TESTED` with no recorded implementation candidates |
| `documented` | Documented in the MDL manual with no corresponding `coverage.json` entry |

A `NOT_TESTED` entry is never presented as verified. Under `--profile mdl-racket`
(or `mdl.analysis.profile: "mdl-racket"`), `unsupported` and `divergent`
primitives surface `MDL-CMP-001` warnings.

## Dual Manifest Governance (`sources.lock.json` vs `runtime-compatibility.json`)

- **`sources.lock.json`** pins the immutable **historical reader-oracle** (`mdl_racket` @ `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`) and historical corpora (`mdl_docs`, `mit_zork`, `mdlzork`). Advancing developer-tooling features never automatically advances the historical reader-oracle baseline.
- **`runtime-compatibility.json`** pins the accepted developer-tooling runtime revisions (`listener`, `debugger`, and `testing` @ `fc09b27af2dfaac32d8c8b946606bd7bbb96c0a8`). Both manifests are validated by `scripts/test-release-guards.mjs` and recorded in `PROVENANCE.json`.
