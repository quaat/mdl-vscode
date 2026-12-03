# ADR-0012: Workspace `FLOAD` Resolution and Binding-Candidate Model

- **Status**: Accepted (M3B, `v0.3.0`)
- **Context**: Historical MDL uses dynamic scoping (`LVAL` `.X`, `GVAL` `,X`), OBLIST-qualified ATOMs (`FOO!-OB`), `EVALTYPE`/`APPLYTYPE`, and runtime `FLOAD` file loading (including PDP-10 ITS filenames like `"PRIM NBIN"`).
- **Decision**:
  1. Model definitions and references conservatively via a **binding-candidate model** rather than assuming lexical scoping or unique resolution. Local references inside an explicit `BindingRegion` (`DEFINE`, `DEFMAC`, `FUNCTION`, `PROG`, `REPEAT`, `BIND`) resolve to local parameters/bindings first; ambiguous cross-file definitions return all plausible candidates rather than picking the first match; `findReferences` distinguishes `exact-binding` matches from `apparent-name` matches with explicit dynamic caveats.
  2. Resolve `FLOAD` calls strictly statically without executing MDL code, classifying every edge as `resolved`, `conditional`, `dynamic`, `ambiguous`, `missing`, `external-blocked`, or `historical-unmapped`.
  3. Never guess filesystem paths for historical ITS filenames; require explicit `pathMappings` in `mdl.project.json` (`schemaVersion: 1`).
  4. Enforce canonical `fs.realpathSync` containment checks, reject `..` traversal, symlinks/junctions escaping workspace roots, and network URIs (`external-blocked`), and bound dependency traversal depth (`HARD_MAX_DEPENDENCY_DEPTH = 32`).
- **Consequences**: Cross-file navigation and completion are safe in Restricted Mode, accurate on modern `mdl-racket` projects and historical Zork archives alike, and never silently misrepresent dynamic ambiguity as certainty.
