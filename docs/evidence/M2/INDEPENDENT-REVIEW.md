# Independent Adversarial Review — M1.1 and M2

## Reviewer & Tooling Note

- **Primary Attempt (`codex exec --sandbox read-only`)**: Failed with
  `codex_login::auth::manager: Failed to refresh token ... HTTP 401 unauthorized_unknown`.
- **Fallback Reviewer**: Fresh independent read-only `research` subagent
  (`M2 Independent Reviewer`, conversation `2b1acbad-e5d1-426b-8090-e3c4541f3192`).
  This is an automated read-only subagent review, not a human maintainer review.

## Findings and Dispositions

| # | Severity | Summary | Disposition |
| --- | --- | --- | --- |
| 1 | High | `GDECL` / `MANIFEST` type-specification `FORM`s were analyzed as evaluated `SUBR` calls (`<GDECL (X) <FIX>>` -> false-positive `MDL-SEM-004`) | **FIXED**: `GDECL` and `MANIFEST` push children with `quoted: true`. Regression test added in `analysis.test.ts`. |
| 2 | Medium | Quoted parameters with default values `('A 1)` triggered false-positive `MDL-SEM-001` | **FIXED**: `inspectParamList` unwraps `Quote` inside parameter `List`. Regression test added in `analysis.test.ts`. |
| 3 | Medium | `mdl-lint` read entire files before checking `maxFileSize`, and `readdirSync`/`lstatSync` lacked `try/catch` | **FIXED**: `cli.ts` checks `lstatSync(file).size` before `readFileSync` (emitting `MDL-LIM-001` on oversized files) and wraps dir/stat calls in `try/catch`. Regression test added in `lint.test.ts`. |
| 4 | Medium | `Typed` (`#DECL`) and `<QUOTE ...>` skipped `MDL-DYN-001` (`%`/`%%`) and `MDL-CMP-002` (`!"a`, `..X`) checks | **FIXED**: `Typed` and `QUOTE` visit children with `quoted: true`. Regression test added in `analysis.test.ts`. |
| 5 | Medium | `analyzeDocument` missed `..1` (`D-03`) and `<PUT ,READ-TABLE ...>` (`MDL-DYN-002`) | **FIXED**: Checks `Number` starting with `.` inside `LVal`, and both `LVal`/`GVal` on `PUT`. Regression test added in `analysis.test.ts`. |
| 6 | Low | OBLIST trailer (`!-`) identity ignored in special-form dispatch, duplicate param check, and hover | **FIXED**: Special-form dispatch and `getHover` require unqualified or ROOT `!-` atoms; duplicate param check uses full `atomIdentityKey`. Regression test added in `analysis.test.ts`. |
| 7 | Low | `getCompletions` missed `.X`/`,X` once typing started; `providers.ts` used linear child scans | **FIXED**: Checks preceding `.`/`,` prefix token for atoms; `isInsideCommentOrString` and `getSignatureHelp` use `O(log N)` binary search. Regression test added in `analysis.test.ts`. |
| 8 | Low | `mdl.manual.baseUrl` lacked `"scope": "application"` in `package.json` | **FIXED**: Added `"scope": "application"` to `mdl.manual.baseUrl` in `packages/vscode-mdl/package.json`. |
| — | Packaging | `packages/mdl-lint/package.json` listed bundled `@mdl-tools/*` under `dependencies`, causing offline `npm install` of `.tgz` to query npm | **FIXED**: Moved `@mdl-tools/*` to `devDependencies` since `dist/cli.js` is self-contained via `esbuild`. |
