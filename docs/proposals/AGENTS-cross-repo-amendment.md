# Proposed Amendment to `mdl-vscode/AGENTS.md` — Controlled Cross-Repository Development Policy

- **Status**: Proposed (requires maintainer review and approval before modifying `mdl-vscode/AGENTS.md`)
- **Date**: 2026-12-09
- **Context**: `mdl-vscode` M6A (persistent listener), M6B (native debugger), and M7.0 (native testing feasibility) demonstrated that IDE-runtime integration requires coordinated changes in both `quaat/mdl-vscode` and `quaat/mdl-racket`, while preserving `mdl-racket`'s historical Zork/MDL semantics and `mdl-vscode`'s static/non-evaluating guarantees.

## Proposed Replacement Text

Replace the current absolute rule in `mdl-vscode/AGENTS.md`:

> - **Do not modify `mdl-racket`**: any proposed change to MDL-Racket must be
>   written as a proposal under `docs/proposals/` and submitted for maintainer
>   review.

with:

> - **Controlled cross-repository development (`quaat/mdl-racket`)**:
>   Direct edits to `mdl-racket` `main` or local dirty working trees are
>   prohibited. Upstream changes in `mdl-racket` are permitted only under
>   all of the following conditions:
>   1. **Explicitly authorized scope**: the current assignment or maintainer
>      decision explicitly authorizes upstream work (experimental or
>      production).
>   2. **Separate branches and worktrees**: all upstream work MUST occur in a
>      dedicated branch and isolated git worktree branched from the pinned or
>      accepted `mdl-racket` revision.
>   3. **Independent upstream tests and review**: upstream changes MUST pass
>      `mdl-racket`'s own test suites (`make test`, `make m4-check`, and
>      feature-specific suites) and receive an independent review before
>      acceptance.
>   4. **Preservation of historical semantics**: upstream changes MUST NOT
>      alter historical Zork gameplay, persistence, `#lang mdl` non-printing
>      module semantics, or pinned Confusion parity baselines.
>   5. **Documented dependency ordering & manifest separation**:
>      `sources.lock.json` pins the historical language/reader conformance oracle
>      and reference corpora (`mdl_docs`, `mit_zork`, `mdlzork`, `mdl_racket`
>      reader baseline), whereas `runtime-compatibility.json` pins the
>      developer-tooling runtime revisions (`listener`, `debugger`, future
>      `testing`). Advancing a developer-tooling runtime in
>      `runtime-compatibility.json` MUST NOT automatically advance the historical
>      reader-oracle baseline in `sources.lock.json`. Both manifests MUST only
>      be updated after upstream acceptance, with upstream PR/merge occurring
>      before dependent `mdl-vscode` production pins are finalized.
>   6. **Explicit maintainer approval**: production merges to `main` and
>      release tags in either repository require explicit maintainer
>      authorization. Experimental spikes MUST remain on unmerged
>      experimental branches.
