# M4 Formatter Performance Evidence

- **Script**: `node --expose-gc scripts/bench-m4.mjs`
- **Code-Bearing Commit**: `ee378cc`

## Latency & Memory Budgets

| Benchmark | p50 (ms) | p95 (ms) | Budget p95 (ms) | Status |
| --- | --- | --- | --- | --- |
| `formatDocument(small)` | 0.11 | 0.27 | <= 5.0 | `PASS` |
| `formatDocument(medium-40x)` | 2.26 | 3.83 | <= 25.0 | `PASS` |
| `formatDocument(large-300x)` | 17.28 | 26.78 | <= 150.0 | `PASS` |
| `formatRange(large-300x)` | 16.88 | 19.28 | <= 150.0 | `PASS` |
| `formatDocument(deep-2000)` | 2.68 | 4.40 | <= 50.0 | `PASS` |

- **Process memory after GC**: `rss = 254.3 MiB`, `heapUsed = 5.0 MiB`.

## Adversarial Complexity Checks

- **16,384 nested `%'` `ReadMacro`s**: `< 20 ms` (`O(N)` linear time).
- **4,000 nested `'` quotes (`''''...<A\n1>`)**: `< 200 ms` (`O(1)` active container & comment stack lookup in `MonotonicCstCursor`).
- **Pre-parse UTF-8 byte cap**: Over-limit inputs (`> maxFileSize`, clamped to `HARD_MAX_FILE_SIZE` = `1,048,576` bytes) abstain before `parse()` is invoked, and `computeLineEdits` aborts before string allocation if estimated output bytes exceed `maxOutputBytes`.
