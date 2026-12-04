import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { formatDocument, formatRange } = require(path.join(ROOT, "packages", "mdl-formatter", "out", "src", "index.js"));

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function bench(name, fn, iterations, budgetP95Ms) {
  for (let i = 0; i < 5; i++) fn();
  const times = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p50 = percentile(times, 50);
  const p95 = percentile(times, 95);
  const pass = p95 <= budgetP95Ms;
  console.log(
    `[bench-m4] ${name}: p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms (budget <= ${budgetP95Ms}ms) ${pass ? "PASS" : "FAIL"}`
  );
  if (!pass) {
    throw new Error(`Benchmark ${name} exceeded p95 budget: ${p95.toFixed(2)}ms > ${budgetP95Ms}ms`);
  }
  return { name, p50, p95, budgetP95Ms };
}

const smallText = '<DEFINE FACT (N)\n  <COND (<L? .N 2>\n1)\n(T\n<* .N <FACT <- .N 1>>>)>>\n';
const mediumText = smallText.repeat(40);
const largeText = smallText.repeat(300);
const deep2000 = "<".repeat(2000) + "\n1" + ">".repeat(2000);

const results = [
  bench("formatDocument(small)", () => formatDocument(smallText), 100, 5),
  bench("formatDocument(medium-40x)", () => formatDocument(mediumText), 40, 25),
  bench("formatDocument(large-300x)", () => formatDocument(largeText), 20, 150),
  bench("formatRange(large-300x)", () => formatRange(largeText, 0, 500), 20, 150),
  bench("formatDocument(deep-2000)", () => formatDocument(deep2000), 20, 50),
];

if (typeof global.gc === "function") global.gc();
const mem = process.memoryUsage();
console.log(
  `[bench-m4] memory: rss=${(mem.rss / 1024 / 1024).toFixed(1)}MiB heapUsed=${(mem.heapUsed / 1024 / 1024).toFixed(1)}MiB`
);
if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ results, rssMiB: mem.rss / 1024 / 1024, heapUsedMiB: mem.heapUsed / 1024 / 1024 }, null, 2));
}
