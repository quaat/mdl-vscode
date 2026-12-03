# ADR-0010: Test Corpora and Dependency Pinning

- **Status**: Accepted
- **Date**: 2026-12-03

## Context
Conformance and corpus tests require historical Zork sources (`mit_zork`, `mdlzork`), the manual (`mdl_docs`), and `mdl-racket` without vendoring external repositories or allowing CRLF/version drift.

## Decision
- Pin all external repositories by exact commit SHA in `sources.lock.json`.
- `scripts/fetch-corpora.mjs` fetches shallow clones into `.cache/corpora/<name>` using `-c core.autocrlf=false` and verifies `HEAD` matches the locked SHA.
- Never vendor corpora into Git; keep only self-authored test fixtures in-repo.
- Pin all npm dependencies to exact versions (no `^` or `~`) with a committed `package-lock.json`, and pin GitHub Actions by commit SHA.

## Alternatives Considered
- Vendoring historical sources: bloats repository and mixes third-party provenance.

## Consequences
Reproducible offline/CI verification against exact upstream commits.
