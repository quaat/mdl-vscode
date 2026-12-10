# M7.0 & M7.1 Formal Acceptance Record

- **Date**: 2026-12-09
- **Status**: **ACCEPTED**

## 1. Accepted Upstream & Downstream Revisions

| Component | Repository / PR | Accepted Commit | Verification |
| --- | --- | --- | --- |
| M7.0 Listener & Debugger Docs | `quaat/mdl-racket#241` | `ac69ed5902d4bf0d06d89fc655eb291b9dcfcb34` (merged `e466332a2bf0813b67bf68c22c37281e73dd2407`) | 10/10 hosted checks PASS |
| M7.0 Stabilization & Feasibility | `quaat/mdl-vscode#10` | `d184263477dad3b1a2b05d704ec3569ed7b5ec67` (merged `a3bec32d2cc455c927b1ab29eed68b45ab32e9d1`) | 15/15 hosted checks PASS; post-merge `main` CI green |
| M7.1 Native Testing Runtime | `quaat/mdl-racket#242` | `d86d557b02615455249d417cfa30783d7075985a` (merged `fc09b27af2dfaac32d8c8b946606bd7bbb96c0a8`) | 10/10 hosted checks PASS; 5812/5812 local Racket tests PASS |
| M7.0 Feasibility Spike (Unmerged) | `exp/m7.0-native-testing-spike` | `962912b` | Retained as historical experimental evidence; **not merged** |

## 2. Governance & Runtime Pinning

- `AGENTS.md` updated with the approved cross-repository development policy (`docs/proposals/AGENTS-cross-repo-amendment.md`).
- ADRs `0026` through `0034` marked **Accepted**.
- `runtime-compatibility.json` updated with `"testing"` role pinning `fc09b27af2dfaac32d8c8b946606bd7bbb96c0a8` (`mdl/test-protocol` `"1.0"`).
- `sources.lock.json` reader-oracle baseline (`f17e7b9a3458443a8cbfcb00e36e822cd0da6c41`) preserved unchanged.
