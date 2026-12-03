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

const sizes = [20_000, 80_000, 320_000];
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
    if (name === "manyDiagnostics" && n === 320_000) {
      if (!lastDoc.diagnosticsTruncated) {
        throw new Error("Expected diagnosticsTruncated === true for 320k unmatched ')'");
      }
      if (lastDoc.diagnostics.length !== HARD_MAX_DIAGNOSTICS + 1) {
        throw new Error(
          `Expected ${HARD_MAX_DIAGNOSTICS + 1} diagnostics, got ${lastDoc.diagnostics.length}`
        );
      }
    }
  }
  const ratio = timings[320_000] / timings[80_000];
  report[name] = { timings, ratio80kTo320k: ratio };
  // 4x input size must scale sub-quadratically (< 10x)
  if (timings[320_000] > 80 && ratio > 10) {
    throw new Error(`Superlinear scaling detected for ${name}: 80k=${timings[80_000]}ms, 320k=${timings[320_000]}ms (ratio=${ratio.toFixed(2)})`);
  }
}

// Verify hard ceiling > workspace override
const huge = "<".repeat(HARD_MAX_FILE_SIZE + 100);
const hugeDoc = parse(huge, { maxFileSize: HARD_MAX_FILE_SIZE * 2 });
if (!hugeDoc.tooLarge) {
  throw new Error("Expected HARD_MAX_FILE_SIZE to clamp caller maxFileSize");
}

console.log(JSON.stringify(report));
