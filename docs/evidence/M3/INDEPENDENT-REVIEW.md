# M2.1 + M3 Independent Adversarial Review (`v0.3.0`)

- **Codex CLI check**: Attempted `codex exec "Reply with OK"`. Failed with `401 Unauthorized: Your access token could not be refreshed. Please log out and sign in again.`
- **Alternative Review Arrangement**: Fresh, read-only `research` subagent (`M3 Independent Adversarial Reviewer`, conversation `806f8bbb-7c7c-4e3b-b970-d74f2dc65734`; explicitly **not** Codex), instructed to construct concrete counterexamples across all 16 audit areas.

## Findings and Dispositions

| # | Severity | Area | Summary | Disposition |
| --- | --- | --- | --- | --- |
| 1 | `High` | LSP / Limits | `server.ts` dropped `mdl.maxFileSize` and discarded valid rules when any unknown rule ID existed | **Resolved** (`applyMdlSettings` forwards `maxFileSize`, warns on invalid keys, applies valid overrides) — Re-verified |
| 2 | `High` | LSP / Isolation | Virtual URIs (`untitled:`, `vscode-vfs:`) could resolve into `process.cwd()` workspace root | **Resolved** (`\0virtual:${encodeURIComponent(uri)}` bypasses `path.resolve` and `findRootForFile`) — Re-verified |
| 3 | `High` | `FLOAD` / LSP | Watched-file / workspace-folder changes left stale `floadEdges` and diagnostics on open docs; `mdl.project.json` not watched | **Resolved** (watches `**/mdl.project.json`, reloads root config and calls `reanalyzeOpenDocuments()`) — Re-verified |
| 4 | `High` | Security / Manual | `resolveManualTargets` lacked `hasOwnProperty` guard on `Object.prototype` keys (`constructor`, `toString`) | **Resolved** (`Object.prototype.hasOwnProperty.call` on all lookups + unit test) — Re-verified |
| 5 | `Medium` | Case / OBLIST | `<NTH!->` (`ROOT`-qualified) bypassed `MDL-SEM-004`/`MDL-CMP-001` | **Resolved** (`isRootOrUnqualified(headAtom)`) — Re-verified |
| 6 | `Medium` | Eval Contexts | Order-dependent `redefinedNames` and `hasTypeCustomization` caused false positives | **Resolved** (deferred `MDL-SEM-004`/`005` emission until after walk) — Re-verified |
| 7 | `Medium` | `FLOAD` / Symlinks | In-workspace symlink check ran after `realpathSync`; symlinked root caused duplicate entries | **Resolved** (per-segment `lstatSync` before `realpathSync` + canonical `normalizePath`) — Re-verified |
| 8 | `Medium` | Eval Contexts | `COND` non-first clause predicates had `isConditional: false` | **Resolved** (`i > 0 || j > 0 || Boolean(inConditional)`) — Re-verified |
| 9 | `Medium` | OBLIST | Leading `!-FOO` atom syntax returned as `pname` without trailer | **Open (non-blocking)** — Tracked for M4/syntax polish |
| 10 | `Medium` | CLI / LSP Parity | `mdl-lint --config` does not ingest `mdl.project.json`; byte vs UTF-16 size limit difference | **Open (non-blocking)** — Documented |
| 11 | `Low` | OBLIST | `getCompletions` replacement span uses `tok.text.indexOf("!-")` | **Open (non-blocking)** |
| 12 | `Low` | `FLOAD` | Space in relative modern `FLOAD` path without `/` matches ITS heuristic | **Open (non-blocking)** |
| 13 | `Low` | Registry | `localeCompare` sorting and non-nested `parseParams` regex in `build-registry.mjs` | **Open (non-blocking)** |
| 14 | `Low` | Security Tests | `bundleForbidden` omits `child_process`/`net` on `dist/*.js` (SDK transport) while scanning all first-party `src/` | **Accepted & Documented** |

## Independent Re-Verification

All 8 resolved findings (#1–#8) were re-verified in the final source files by `M3 Independent Adversarial Reviewer` (`806f8bbb-7c7c-4e3b-b970-d74f2dc65734`): **0 Critical** and **0 High** findings remain.
