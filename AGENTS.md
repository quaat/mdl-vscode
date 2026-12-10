# Agent contract — MDL Language Support for Visual Studio Code

Read this file **before doing any development**. Read `docs/STATUS.md`,
`docs/ARCHITECTURE.md`, `docs/DEVELOPMENT-PLAN.md`, `docs/CONFORMANCE.md`,
`docs/SECURITY.md`, and `docs/LANGUAGE-SUPPORT.md` next. Always read the
relevant source files before editing.

## Mission and non-negotiable rules

- Primary objective: build a maintainable Visual Studio Code extension and
  shared static-analysis foundation for MDL, targeting both historical MDL
  source code and modern MDL application development using MDL-Racket.
- Use the original MDL manual (`sources.lock.json`: `mdl_docs`) as the
  normative source for historical language syntax and semantics. Use
  MDL-Racket (`sources.lock.json`: `mdl_racket`) as the reader/runtime
  conformance oracle.
- Never silently redefine historical MDL to accommodate implementation
  limitations or divergences. Record every divergence and open question in
  `docs/CONFORMANCE.md` and `conformance/divergences.json`.
- **Never evaluate MDL source code** as part of highlighting, parsing,
  indexing, completion, formatting, or linting.
- **No dangerous APIs in shipped code**: `packages/mdl-syntax`,
  `packages/vscode-mdl` (and future shipped `mdl-analysis` /
  `mdl-language-server` packages) must never import or invoke `child_process`,
  `vm`, `eval`, `new Function`, `worker_threads`, or Node network modules
  (`http`, `https`, `net`, `dgram`, `tls`, `dns`). Test harnesses and offline
  build/conformance scripts under `scripts/` or `test/` may spawn `racket`
  or `git` as needed.
- **Never modify `.cache/`**: fetched corpora under `.cache/corpora/` are
  immutable, gitignored reference inputs verified by commit SHA.
- **Controlled cross-repository development (`quaat/mdl-racket`)**:
  Direct edits to `mdl-racket` `main` or local dirty working trees are
  prohibited. Upstream changes in `mdl-racket` are permitted only under
  all of the following conditions:
  1. **Explicitly authorized scope**: the current assignment or maintainer
     decision explicitly authorizes upstream work (experimental or
     production).
  2. **Separate branches and worktrees**: all upstream work MUST occur in a
     dedicated branch and isolated git worktree branched from the pinned or
     accepted `mdl-racket` revision.
  3. **Independent upstream tests and review**: upstream changes MUST pass
     `mdl-racket`'s own test suites (`make test`, `make m4-check`, and
     feature-specific suites) and receive an independent review before
     acceptance.
  4. **Preservation of historical semantics**: upstream changes MUST NOT
     alter historical Zork gameplay, persistence, `#lang mdl` non-printing
     module semantics, or pinned Confusion parity baselines.
  5. **Documented dependency ordering & manifest separation**:
     `sources.lock.json` pins the historical language/reader conformance oracle
     and reference corpora (`mdl_docs`, `mit_zork`, `mdlzork`, `mdl_racket`
     reader baseline), whereas `runtime-compatibility.json` pins the
     developer-tooling runtime revisions (`listener`, `debugger`, `testing`).
     Advancing a developer-tooling runtime in `runtime-compatibility.json` MUST
     NOT automatically advance the historical reader-oracle baseline in
     `sources.lock.json`. Both manifests MUST only be updated after upstream
     acceptance, with upstream PR/merge occurring before dependent `mdl-vscode`
     production pins are finalized.
  6. **Explicit maintainer approval**: production merges to `main` and
     release tags in either repository require explicit maintainer
     authorization. Experimental spikes MUST remain on unmerged
     experimental branches.
- **Pin everything**: npm dependencies use exact versions (no `^` or `~`) with
  a committed `package-lock.json`. GitHub Actions are pinned by commit SHA
  with a version comment. External corpora are pinned in `sources.lock.json`.
- **Tests first**: write regression tests or grammar assertions before or
  alongside implementing behavior. Track known gaps explicitly rather than
  suppressing assertions.
- **Do not publish to the Marketplace** without explicit maintainer approval.

## Autonomous execution workflow

1. Inspect `docs/STATUS.md`; identify the **first unmet milestone gate**.
2. Inspect relevant source and tests, plus pinned manual/oracle references.
3. Record task tracking locally under `docs/tasks/` (or GitHub issues when
   integrated).
4. Write unit, property, grammar, or differential tests first.
5. Make the smallest semantics-preserving change; keep shared syntax/analysis
   logic in `packages/mdl-syntax` (never duplicate diagnostic or lexical rules
   in `packages/vscode-mdl`).
6. Run `npm run build && npm test`, `npm run test:differential` (when Racket
   is available), `npm run test:integration`, and `npm run package` as
   applicable.
7. Record evidence under `docs/evidence/<milestone>/` and update
   `docs/STATUS.md`, `docs/SYNTAX-TRACEABILITY.md`, `docs/CONFORMANCE.md`, and
   `README.md` at every milestone gate.
8. Label every gate and criterion explicitly as `PASS`, `FAIL`, `BLOCKED`, or
   `NOT RUN`. Never report a gate as passing if required checks were not run.
9. Do **not** proceed to the next milestone gate if the current gate failed.

## Independent review requirement

Changes affecting the lexical specification, lexer, CST parser, Racket AST
projection, or TextMate grammar must receive an independent review (by a
separate reviewer or read-only review subagent) checking invariants,
edge-case safety, and manual/oracle alignment, with findings and dispositions
recorded under `docs/evidence/<milestone>/`.
