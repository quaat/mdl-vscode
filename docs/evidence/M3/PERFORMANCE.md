# M3 Performance & Memory Measurements

- **Node.js**: `v25.9.0`
- **Platform**: `linux/x64`
- **CPU**: `Intel(R) Xeon(R) W-1270P CPU @ 3.80GHz` (16 logical cores)
- **System Memory**: `31.1 GiB`
- **Workload**: 50 MDL files, 500 functions, 49 FLOAD edges
- **Peak RSS**: `141.7 MiB` · **Heap Used**: `20.7 MiB`

| Operation | Iterations | p50 (ms) | p95 (ms) | max (ms) |
| --- | ---: | ---: | ---: | ---: |
| LSP server startup + initialize (5x) | 5 | 58.4654 | 66.6157 | 66.6157 |
| Initial workspace index (50 files / 500 fns) | 5 | 8.3590 | 10.4461 | 10.4461 |
| Incremental updateOverlay (100x) | 100 | 0.1033 | 0.1379 | 0.2139 |
| Hover lookup (200x) | 200 | 0.1287 | 0.2316 | 0.4660 |
| Completion lookup (200x) | 200 | 0.0421 | 0.0628 | 0.1464 |
| Definition lookup (200x) | 200 | 0.0317 | 0.0442 | 0.5307 |
| References lookup (50x) | 50 | 0.0283 | 0.2895 | 0.3554 |
| Semantic tokens (100x) | 100 | 0.0285 | 0.0854 | 0.1199 |
| Diagnostics (100x) | 100 | 0.0008 | 0.0012 | 0.0080 |
