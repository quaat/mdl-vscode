import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { collectCorpusFiles } from "./corpus-files.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { analyzeDocument, DEFAULT_ANALYSIS_CONFIG } = require(
  path.join(ROOT, "packages", "mdl-analysis", "out", "src", "index.js")
);

const strict = process.env.MDL_CI_STRICT === "1";
const updateBaseline = process.argv.includes("--update");

const files = collectCorpusFiles(ROOT);
if (files.length === 0) {
  if (strict) {
    console.error("[false-positives] FAIL (MDL_CI_STRICT=1): no corpus files found");
    process.exit(1);
  }
  console.log("[false-positives] SKIPPED: no corpus files");
  process.exit(0);
}

const byCode = {};
const bySeverity = { error: 0, warning: 0, info: 0 };
let totalErrors = 0;
let totalWarnings = 0;
const errorFiles = [];
const warningFiles = [];

for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const res = analyzeDocument(text, DEFAULT_ANALYSIS_CONFIG);
  const rel = path.relative(path.join(ROOT, ".cache", "corpora"), file).replace(/\\/g, "/");
  for (const d of res.diagnostics) {
    byCode[d.code] = (byCode[d.code] ?? 0) + 1;
    bySeverity[d.severity] = (bySeverity[d.severity] ?? 0) + 1;
    if (d.severity === "error") {
      totalErrors += 1;
      errorFiles.push({
        file: rel,
        code: d.code,
        message: d.message,
        line: res.lineIndex.positionAt(d.start).line + 1,
      });
    } else if (d.severity === "warning" && warningFiles.length < 200) {
      totalWarnings += 1;
      warningFiles.push({
        file: rel,
        code: d.code,
        certainty: d.certainty,
        message: d.message,
        line: res.lineIndex.positionAt(d.start).line + 1,
      });
    } else if (d.severity === "warning") {
      totalWarnings += 1;
    }
  }
}

const outPath = path.join(ROOT, "docs", "evidence", "M2.1", "corpus-false-positives.json");
const payload = {
  totalFiles: files.length,
  totalErrors,
  totalWarnings,
  bySeverity,
  byCode,
  errorFiles,
  warningSample: warningFiles,
};

if (updateBaseline) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  console.log(`[false-positives] Updated baseline ${path.relative(ROOT, outPath)}`);
} else if (fs.existsSync(outPath)) {
  const baseline = JSON.parse(fs.readFileSync(outPath, "utf8"));
  if (baseline.totalFiles !== payload.totalFiles || baseline.totalErrors !== payload.totalErrors) {
    console.error(
      `[false-positives] FAIL: baseline mismatch (expected files=${baseline.totalFiles}, errors=${baseline.totalErrors}; got files=${payload.totalFiles}, errors=${payload.totalErrors}). Pass --update only with documented review.`
    );
    process.exit(1);
  }
}

console.log(
  `[false-positives] Analyzed ${files.length} valid corpus files: totalErrors=${totalErrors}, totalWarnings=${totalWarnings}`,
  byCode
);

if (strict && totalErrors > 0) {
  console.error("[false-positives] FAIL (MDL_CI_STRICT=1): unexpected error diagnostics on valid historical corpora");
  process.exit(1);
}
