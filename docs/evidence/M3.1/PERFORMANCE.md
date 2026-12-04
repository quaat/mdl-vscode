# M3.1 Performance and Memory Retention Evidence (`0.3.1`)

Executed via `node --expose-gc scripts/bench-m3.1.mjs` on Linux (`Node.js v25.9.0`, `x86_64`) after final `0.3.1` build:

| Workload | p50 (ms) | p95 (ms) | Max (ms) | Budget p95 (ms) | Status |
| --- | ---: | ---: | ---: | ---: | --- |
| 1. Small project (10 files) | 2.02 | 16.03 | 16.03 | 100 | `PASS` |
| 2. Pinned Zork corpus | 89.69 | 170.41 | 170.41 | 1000 | `PASS` |
| 3. Pinned `mdl-websrv` corpus | 6.24 | 13.07 | 13.07 | 500 | `PASS` |
| 4. Synthetic 500-file project | 63.84 | 78.22 | 78.22 | 2500 | `PASS` |
| 5. Synthetic 2,000-file project | 248.27 | 267.15 | 267.15 | 8000 | `PASS` |
| 6. Large individual file (~2.5 MiB) | 1077.34 | 1282.66 | 1282.66 | 2500 | `PASS` |
| 7. Adversarial nested/malformed | 1.57 | 5.51 | 5.51 | 100 | `PASS` |
| 8. Lifecycle churn + multi-root (50 cycles) | 0.41 | 0.62 | 1.45 | 50 | `PASS` |

- **Peak RSS**: `748.2 MiB` (budget `< 768 MiB`) — `PASS`
- **Heap used after `removeRoot` + `gc()`**: `7.7 MiB` (`0` retained files in `WorkspaceIndex.getStats()`) — `PASS`
