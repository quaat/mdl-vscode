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
  // Warm up once, then collect median of 5 GC-isolated runs so prior-iteration
  // heap growth does not trigger a major GC inside a subsequent timed window.
  fn();
  globalThis.gc?.();
  const runs = [];
  for (let i = 0; i < 5; i++) {
    globalThis.gc?.();
    const t0 = process.hrtime.bigint();
    fn();
    runs.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  runs.sort((a, b) => a - b);
  return Math.max(runs[2], 0.05);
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
  const metricsBySize = {};
  for (const n of sizes) {
    const input = gen(n);
    const metrics = { tokensProcessed: 0, stackScans: 0, framesPopped: 0, diagnosticsEmitted: 0 };
    let lastDoc = parse(input, { metrics });
    metricsBySize[n] = metrics;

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
    lastDoc = null;

    const ms = measureNs(() => {
      let doc = parse(input);
      doc = null;
    });
    timings[n] = ms;
  }

  const tokRatio = metricsBySize[320_000].tokensProcessed / metricsBySize[80_000].tokensProcessed;
  if (tokRatio > 4.05) {
    throw new Error(`Superlinear token count for ${name}: ratio=${tokRatio.toFixed(2)}`);
  }
  if (metricsBySize[80_000].framesPopped > 0) {
    const popRatio = metricsBySize[320_000].framesPopped / metricsBySize[80_000].framesPopped;
    if (popRatio > 4.05) {
      throw new Error(`Superlinear frame pops for ${name}: ratio=${popRatio.toFixed(2)}`);
    }
  }
  if (name === "nestedOpenIncompatibleClose" && metricsBySize[320_000].stackScans !== 0) {
    throw new Error(
      `Expected O(1) short-circuit (0 stackScans) for ${name}, got ${metricsBySize[320_000].stackScans}`
    );
  }

  const ratio = timings[320_000] / timings[80_000];
  report[name] = { timings, ratio80kTo320k: ratio, metrics: metricsBySize };
  // 4x input size must scale sub-quadratically (< 10x)
  if (timings[320_000] > 80 && ratio > 10) {
    throw new Error(
      `Superlinear scaling detected for ${name}: 80k=${timings[80_000]}ms, 320k=${timings[320_000]}ms (ratio=${ratio.toFixed(2)})`
    );
  }
}

// Verify hard ceiling > workspace override
const huge = "<".repeat(HARD_MAX_FILE_SIZE + 100);
const hugeDoc = parse(huge, { maxFileSize: HARD_MAX_FILE_SIZE * 2 });
if (!hugeDoc.tooLarge) {
  throw new Error("Expected HARD_MAX_FILE_SIZE to clamp caller maxFileSize");
}

console.log(JSON.stringify(report));
