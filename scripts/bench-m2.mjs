import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const {
  analyzeDocument,
  DEFAULT_ANALYSIS_CONFIG,
  getCompletions,
  getHover,
  getSignatureHelp,
} = require(path.join(ROOT, "packages", "mdl-analysis", "out", "src", "index.js"));
const { loadRegistry } = require(
  path.join(ROOT, "packages", "mdl-registry", "out", "src", "index.js")
);

const registry = loadRegistry();
const sample = `<DEFINE ADD1 (X "AUX" (Y 1)) #DECL ((X Y) FIX) <+ .X .Y>>\n`;
const largeText = sample.repeat(2000); // ~116 KB, 2000 functions

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function bench(name, iterations, fn) {
  for (let i = 0; i < Math.min(5, iterations); i++) fn(); // warmup
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = process.hrtime.bigint();
    fn();
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  samples.sort((a, b) => a - b);
  return {
    name,
    iterations,
    p50: percentile(samples, 50).toFixed(4),
    p95: percentile(samples, 95).toFixed(4),
    max: samples[samples.length - 1].toFixed(4),
  };
}

const analysisSample = analyzeDocument(sample, DEFAULT_ANALYSIS_CONFIG, registry);
const hoverOff = sample.indexOf("DEFINE");
const compOff = sample.indexOf(".X") + 1;
const sigOff = sample.indexOf(".Y>>");

const results = [
  bench("analyzeDocument (sample, 100x)", 100, () =>
    analyzeDocument(sample, DEFAULT_ANALYSIS_CONFIG, registry)
  ),
  bench("getHover (1000x)", 1000, () => getHover(analysisSample, hoverOff, registry)),
  bench("getCompletions (1000x)", 1000, () => getCompletions(analysisSample, compOff, registry)),
  bench("getSignatureHelp (1000x)", 1000, () => getSignatureHelp(analysisSample, sigOff, registry)),
  bench("analyzeDocument (116 KB / 2000 functions, 20x)", 20, () =>
    analyzeDocument(largeText, DEFAULT_ANALYSIS_CONFIG, registry)
  ),
];

const cpus = os.cpus();
const cpuModel = cpus.length > 0 ? cpus[0].model : "unknown";
const memGiB = (os.totalmem() / (1024 ** 3)).toFixed(1);

const lines = [
  "# M2.1 Performance Measurements",
  "",
  `- **Node.js**: \`${process.version}\``,
  `- **Platform**: \`${process.platform}/${process.arch}\``,
  `- **CPU**: \`${cpuModel}\` (${cpus.length} logical cores)`,
  `- **Memory**: \`${memGiB} GiB\``,
  `- **Sample size**: ${sample.length} chars; **Large file**: ${largeText.length} chars (2,000 functions)`,
  "",
  "| Operation | Iterations | p50 (ms) | p95 (ms) | max (ms) |",
  "| --- | ---: | ---: | ---: | ---: |",
  ...results.map((r) => `| ${r.name} | ${r.iterations} | ${r.p50} | ${r.p95} | ${r.max} |`),
  "",
];

const outPath = path.join(ROOT, "docs", "evidence", "M2.1", "PERFORMANCE.md");
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, lines.join("\n"), "utf8");
console.log(lines.join("\n"));
