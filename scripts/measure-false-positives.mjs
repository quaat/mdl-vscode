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

const files = collectCorpusFiles(ROOT);
if (files.length === 0) {
  console.log("[false-positives] SKIPPED: no corpus files");
  process.exit(0);
}

const byCode = {};
let totalErrors = 0;
const errorFiles = [];

for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const res = analyzeDocument(text, DEFAULT_ANALYSIS_CONFIG);
  for (const d of res.diagnostics) {
    byCode[d.code] = (byCode[d.code] ?? 0) + 1;
    if (d.severity === "error") {
      totalErrors += 1;
      errorFiles.push({
        file: path.relative(path.join(ROOT, ".cache", "corpora"), file),
        code: d.code,
        message: d.message,
        line: res.lineIndex.positionAt(d.start).line + 1,
      });
    }
  }
}

const outDir = path.join(ROOT, "docs", "evidence", "M2");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, "corpus-false-positives.json"),
  JSON.stringify({ totalFiles: files.length, totalErrors, byCode, errorFiles }, null, 2) + "\n",
  "utf8"
);
console.log(`[false-positives] Analyzed ${files.length} corpus files: totalErrors=${totalErrors}`, byCode);
