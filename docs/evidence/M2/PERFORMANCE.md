# M2 Performance Measurements

- **Node.js**: `v25.9.0`
- **Sample size**: 58 chars; **Large file**: 116000 chars (2,000 functions)

| Operation | Iterations | Total (ms) | Avg (ms) |
| --- | ---: | ---: | ---: |
| analyzeDocument (sample, 100x) | 100 | 4.81 | 0.0481 |
| getHover (1000x) | 1000 | 1.35 | 0.0013 |
| getCompletions (1000x) | 1000 | 1.88 | 0.0019 |
| getSignatureHelp (1000x) | 1000 | 0.91 | 0.0009 |
| analyzeDocument (112 KB / 2000 functions, 10x) | 10 | 259.31 | 25.9311 |
