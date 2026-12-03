# ADR-0001: Monorepo Layout

- **Status**: Accepted
- **Date**: 2026-12-03

## Context
The VS Code extension, future Language Server, and future standalone linter (`mdl-lint`) must share a single lexical specification, parser, and static analysis core without duplicating rules.

## Decision
Use npm workspaces with strict TypeScript:
- `packages/mdl-syntax` (`@mdl-tools/syntax`, private): editor-independent shared syntax core with zero runtime dependencies.
- `packages/vscode-mdl`: VS Code extension bundling `@mdl-tools/syntax`.
- Phases 2–3 will add `packages/mdl-analysis`, `packages/mdl-language-server`, and the `mdl-lint` CLI built on `mdl-syntax`.

## Alternatives Considered
- Single extension package: would couple `mdl-syntax` to VS Code and hinder sharing with `mdl-lint` and LSP.
- Separate repositories: would slow iteration and complicate lockstep testing of shared specs.

## Consequences
Clear package boundaries enforced by `tsconfig` and `package.json` dependencies; `vsce package` uses `--no-dependencies` with `esbuild` bundling `@mdl-tools/syntax` into `dist/extension.js`.
