# Performance report

## Measured

Apple M1, 8 cores, 8 GB, Node v24.6.0. One Node process, local MongoDB, synthetic data (20,000 patients, 30,000 visits, 3,000 stays, 20,000 lab, 20,000 pharmacy, 3,000 stock). The run overlapped briefly with light background work, so treat the figures as approximate. Times in ms.

| Request | 1 user P50 | P95 | P99 | 10 users P50 | P95 | P99 | Size KB |
|---|---|---|---|---|---|---|---|
| patient list | 194 | 207 | 247 | 663 | 812 | 906 | 23 |
| patient search | 344 | 453 | 597 | 952 | 1202 | 1303 | 19 |
| patient by UMR | 3 | 4 | 5 | 20 | 28 | 39 | 1 |
| OP queue | 84 | 89 | 101 | 263 | 333 | 373 | 29 |
| visits of a patient | 68 | 70 | 72 | 174 | 254 | 271 | 1 |
| IPD roster | 19 | 24 | 25 | 51 | 68 | 81 | 18 |
| lab receipts | 43 | 46 | 47 | 128 | 187 | 244 | 8 |
| lab receipts of a patient | 21 | 22 | 26 | 51 | 77 | 92 | 0 |
| pharmacy receipts | 42 | 44 | 46 | 121 | 170 | 189 | 7 |
| pharmacy stock | 36 | 39 | 57 | 285 | 369 | 390 | 686 |
| dashboard | 268 | 283 | 307 | 1913 | 2162 | 2563 | 1 |

The slowest are the dashboard, patient search and patient list. The staff app loads as one 4.6 MB script (1.2 MB compressed). The pharmacy stock list returns everything at once, 686 KB for 3,000 items.

## Projected, not measured

More PM2 workers should raise throughput until MongoDB is the limit. Rate limits are counted per worker, so the real limits rise with the worker count. Production speed, network time and larger data were not tested.
