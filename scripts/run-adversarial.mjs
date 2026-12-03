import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const {
  parse,
  HARD_MAX_DIAGNOSTICS,
  HARD_MAX_FILE_SIZE,
} = require(path.join(ROOT, "packages", "mdl-syntax", "out", "src", "index.js"));

function measureNs(fn) {
  // Warm up once, then take median of 3 runs to avoid single-run GC jitter
  fn();
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const t0 = process.hrtime.bigint();
    fn();
    runs.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  runs.sort((a, b) => a - b);
  return Math.max(runs[1], 0.05);
}

const sizes = [10_000, 40_000, 160_000];
const generators = {
  repeatedPeriods: (n) => ".".repeat(n),
  nestedOpenIncompatibleClose: (n) => "<".repeat(n / 2) + ")".repeat(n / 2),
  longQualifiedAtom: (n) => "A" + "!-B".repeat(Math.floor(n / 3)),
  manyDiagnostics: (n) => ")".repeat(n),
};

const report = {};
for (const [name, gen] of Object.entries(generators)) {
  const timings = {};
  for (const n of sizes) {
    const input = gen(n);
    let lastDoc;
    const ms = measureNs(() => {
      lastDoc = parse(input);
    });
    timings[n] = ms;
    if (name === "manyDiagnostics" && n === 160_000) {
      if (!lastDoc.diagnosticsTruncated) {
        throw new Error("Expected diagnosticsTruncated === true for 160k unmatched ')'");
      }
      if (lastDoc.diagnostics.length !== HARD_MAX_DIAGNOSTICS + 1) {
        throw new Error(
          `Expected ${HARD_MAX_DIAGNOSTICS + 1} diagnostics, got ${lastDoc.diagnostics.length}`
        );
      }
    }
  }
  const ratio = timings[160_000] / timings[40_000];
  report[name] = { timings, ratio40kTo160k: ratio };
  // 4x input size must scale sub-quadratically (< 10x, allowing for small-ms noise)
  if (timings[160_000] > 50 && ratio > 10) {
    throw new Error(`Superlinear scaling detected for ${name}: 40k=${timings[40_000]}ms, 160k=${timings[160_000]}ms (ratio=${ratio.toFixed(2)})`);
  }
}

// Verify hard ceiling > workspace override
const huge = "<".repeat(HARD_MAX_FILE_SIZE + 100);
const hugeDoc = parse(huge, { maxFileSize: HARD_MAX_FILE_SIZE * 2 });
if (!hugeDoc.tooLarge) {
  throw new Error("Expected HARD_MAX_FILE_SIZE to clamp caller maxFileSize");
}

console.log(JSON.stringify(report));
