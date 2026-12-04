# M4 Formatter Performance Evidence

- **Script**: `node --expose-gc scripts/bench-m4.mjs`
- **Commit**: `c8fcf52`

## Latency & Memory Budgets

| Benchmark | p50 (ms) | p95 (ms) | Budget p95 (ms) | Status |
| --- | --- | --- | --- | --- |
| `formatDocument(small)` | 0.09 | 0.32 | <= 5.0 | `PASS` |
| `formatDocument(medium-40x)` | 2.08 | 3.31 | <= 25.0 | `PASS` |
| `formatDocument(large-300x)` | 17.37 | 25.22 | <= 150.0 | `PASS` |
| `formatRange(large-300x)` | 15.78 | 16.30 | <= 150.0 | `PASS` |
| `formatDocument(deep-2000)` | 2.61 | 3.73 | <= 50.0 | `PASS` |

- **Process memory after GC**: `rss = 253.8 MiB`, `heapUsed = 5.0 MiB`.

## Adversarial Complexity Checks

- **16,384 nested `%'` `ReadMacro`s**: `9.6 ms` (verified `O(N)` linear time; reduced from `1877.8 ms` prior to `c8fcf52`).
- **4,000 nested `'` quotes (`''''...<A\n1>`)**: `< 200 ms` (verified `O(1)` active container & comment stack lookup in `MonotonicCstCursor`).
- **Pre-parse UTF-8 byte cap**: Over-limit inputs (`> maxFileSize`, clamped to `HARD_MAX_FILE_SIZE` = `8,388,608` bytes) abstain before `parse()` is invoked, and `computeLineEdits` aborts before string allocation if estimated output bytes exceed `maxOutputBytes`.
