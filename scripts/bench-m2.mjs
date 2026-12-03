import fs from "node:fs";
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
const largeText = sample.repeat(2000); // ~112 KB, ~2000 functions

function bench(name, iterations, fn) {
  fn(); // warmup
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) fn();
  const totalMs = Number(process.hrtime.bigint() - t0) / 1e6;
  return { name, iterations, totalMs: totalMs.toFixed(2), avgMs: (totalMs / iterations).toFixed(4) };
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
  bench("analyzeDocument (112 KB / 2000 functions, 10x)", 10, () =>
    analyzeDocument(largeText, DEFAULT_ANALYSIS_CONFIG, registry)
  ),
];

const lines = [
  "# M2 Performance Measurements",
  "",
  `- **Node.js**: \`${process.version}\``,
  `- **Sample size**: ${sample.length} chars; **Large file**: ${largeText.length} chars (2,000 functions)`,
  "",
  "| Operation | Iterations | Total (ms) | Avg (ms) |",
  "| --- | ---: | ---: | ---: |",
  ...results.map((r) => `| ${r.name} | ${r.iterations} | ${r.totalMs} | ${r.avgMs} |`),
  "",
];

const outPath = path.join(ROOT, "docs", "evidence", "M2", "PERFORMANCE.md");
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, lines.join("\n"), "utf8");
console.log(lines.join("\n"));
