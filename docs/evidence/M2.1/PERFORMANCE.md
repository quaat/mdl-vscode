# M2.1 Performance Measurements

- **Node.js**: `v25.9.0`
- **Platform**: `linux/x64`
- **CPU**: `Intel(R) Xeon(R) W-1270P CPU @ 3.80GHz` (16 logical cores)
- **Memory**: `31.1 GiB`
- **Sample size**: 58 chars; **Large file**: 116000 chars (2,000 functions)

| Operation | Iterations | p50 (ms) | p95 (ms) | max (ms) |
| --- | ---: | ---: | ---: | ---: |
| analyzeDocument (sample, 100x) | 100 | 0.0357 | 0.0687 | 0.5637 |
| getHover (1000x) | 1000 | 0.0009 | 0.0022 | 0.2438 |
| getCompletions (1000x) | 1000 | 0.0326 | 0.0671 | 0.3242 |
| getSignatureHelp (1000x) | 1000 | 0.0006 | 0.0015 | 0.0191 |
| analyzeDocument (116 KB / 2000 functions, 20x) | 20 | 24.5589 | 40.9454 | 40.9481 |
