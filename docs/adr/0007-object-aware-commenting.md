# ADR-0007: Object-Aware Commenting

- **Status**: Accepted
- **Date**: 2026-12-03

## Context
MDL `;` comments out the **next MDL object** (which may span multiple lines, e.g., `; <DEFINE FOO ...>`), not the rest of the physical line. Standard VS Code line comments (`lineComment: ";"`) would corrupt multi-line forms or leave half an object uncommented.

## Decision
Declare no `lineComment` or `blockComment` in `language-configuration.json`. Instead, bind `Ctrl+/` (`Cmd+/` on macOS) to `mdl.toggleObjectComment` when `editorLangId == mdl`, using the CST to toggle `;` on maximal complete objects starting on the selected lines (refusing incomplete objects and never toggling string-literal comments).

## Alternatives Considered
- Setting `lineComment: ";"`: breaks MDL syntax on multi-line forms.

## Consequences
Safe, semantically valid commenting in MDL files; requires `mdl-syntax` CST in the extension.
