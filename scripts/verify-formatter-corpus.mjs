import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { collectCorpusFiles } from "./corpus-files.mjs";
import { classifyManualBlocks } from "./classify-manual-blocks.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { formatDocument } = require(path.join(ROOT, "packages", "mdl-formatter", "out", "src", "index.js"));
const STRICT = process.env.MDL_CI_STRICT === "1";
const REQUIRE_RACKET = process.env.MDL_FORMATTER_REQUIRE_RACKET === "1";

function checkRacket() {
  const res = spawnSync("racket", ["--version"], { encoding: "utf8" });
  return res.status === 0 ? (res.stdout || res.stderr || "").trim() : null;
}

function stripSpans(v) {
  if (Array.isArray(v)) return v.map(stripSpans);
  if (v && typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v).sort()) {
      if (k === "line" || k === "column") continue;
      out[k] = stripSpans(v[k]);
    }
    return out;
  }
  return v;
}

function runSuite(label, items, tmpDir, racketAvailable, mdlRacketDir) {
  const stats = {
    label,
    total: items.length,
    formatted: 0,
    unchanged: 0,
    intentionallyAbstained: 0,
    unsupportedByRuntimeReader: 0,
    validationFailed: 0,
    astCompared: 0,
    astMismatch: 0,
    idempotenceFailed: 0,
  };
  const pairs = [];

  for (let i = 0; i < items.length; i++) {
    const { name, text } = items[i];
    const res = formatDocument(text);

    if (res.status === "validation-failed") {
      stats.validationFailed += 1;
      console.error(`[verify-formatter-corpus] [${label}] validation-failed on ${name}: ${res.reason}`);
      continue;
    }
    if (res.status === "abstained") {
      stats.intentionallyAbstained += 1;
      continue;
    }
    if (res.status === "formatted") stats.formatted += 1;
    else stats.unchanged += 1;

    const r2 = formatDocument(res.text);
    if (r2.status !== "unchanged" || r2.changed) {
      stats.idempotenceFailed += 1;
      console.error(`[verify-formatter-corpus] [${label}] idempotence failure on ${name} (status=${r2.status})`);
    }

    if (res.changed) {
      const origCopy = path.join(tmpDir, `${label}-${i}.orig.mdl`);
      const fmtCopy = path.join(tmpDir, `${label}-${i}.fmt.mdl`);
      fs.writeFileSync(origCopy, text, "utf8");
      fs.writeFileSync(fmtCopy, res.text, "utf8");
      pairs.push({ name, origCopy, fmtCopy });
    }
  }

  if (racketAvailable && pairs.length > 0) {
    const listPath = path.join(tmpDir, `${label}-list.txt`);
    const allPaths = pairs.flatMap((p) => [p.origCopy, p.fmtCopy]);
    fs.writeFileSync(listPath, allPaths.join("\n") + "\n", "utf8");

    const stdout = execFileSync(
      "racket",
      [path.join(ROOT, "conformance", "racket", "dump-ast.rkt"), mdlRacketDir, listPath],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
    );
    const lines = stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

    // Fail-closed inventory verification: exact count & no duplicates
    if (lines.length !== allPaths.length) {
      throw new Error(
        `[${label}] Expected ${allPaths.length} dump-ast.rkt results, got ${lines.length}`
      );
    }
    const byFile = new Map();
    for (const entry of lines) {
      if (byFile.has(entry.file)) {
        throw new Error(`[${label}] Duplicate dump-ast.rkt result for ${entry.file}`);
      }
      byFile.set(entry.file, entry);
    }

    for (const pair of pairs) {
      const a = byFile.get(pair.origCopy);
      const b = byFile.get(pair.fmtCopy);
      if (!a || !b) {
        stats.astMismatch += 1;
        console.error(`[verify-formatter-corpus] [${label}] Missing dump-ast output for ${pair.name}`);
        continue;
      }
      if (!a.ok && !b.ok) {
        // Explicitly counted as unsupported by runtime reader (never counted as AST match)
        stats.unsupportedByRuntimeReader += 1;
        continue;
      }
      if (
        a.ok !== b.ok ||
        !Array.isArray(a.nodes) ||
        !Array.isArray(b.nodes) ||
        JSON.stringify(stripSpans(a.nodes)) !== JSON.stringify(stripSpans(b.nodes))
      ) {
        stats.astMismatch += 1;
        console.error(`[verify-formatter-corpus] [${label}] Racket AST mismatch on ${pair.name}`);
      } else {
        stats.astCompared += 1;
      }
    }
  }

  return stats;
}

function main() {
  const files = collectCorpusFiles(ROOT);
  const manualDocsDir = path.join(ROOT, ".cache", "corpora", "mdl_docs");
  if (files.length === 0 || !fs.existsSync(manualDocsDir)) {
    if (STRICT) {
      console.error("[verify-formatter-corpus] FAIL (MDL_CI_STRICT=1): corpora missing");
      return 1;
    }
    console.log("[verify-formatter-corpus] SKIPPED: corpora missing");
    return 0;
  }

  const racketVer = checkRacket();
  const mdlRacketDir = path.join(ROOT, ".cache", "corpora", "mdl_racket");
  const racketAvailable = Boolean(racketVer && fs.existsSync(mdlRacketDir));
  if (!racketAvailable && REQUIRE_RACKET) {
    console.error("[verify-formatter-corpus] FAIL (MDL_FORMATTER_REQUIRE_RACKET=1): racket or mdl_racket missing");
    return 1;
  }

  const corpusItems = files.map((f) => ({
    name: path.relative(ROOT, f),
    text: fs.readFileSync(f, "utf8"),
  }));
  const manualData = classifyManualBlocks(ROOT);
  const manualBlocks = (manualData?.blocks ?? [])
    .filter((b) => b.category === "reader-valid")
    .map((b) => ({ name: b.id, text: b.code }));

  if (corpusItems.length === 0 || manualBlocks.length === 0) {
    console.error("[verify-formatter-corpus] FAIL: empty corpus or manual block inventory");
    return 1;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-fmt-corpus-"));
  try {
    const corpusStats = runSuite("corpus", corpusItems, tmpDir, racketAvailable, mdlRacketDir);
    const manualStats = runSuite("manual", manualBlocks, tmpDir, racketAvailable, mdlRacketDir);

    console.log("[verify-formatter-corpus] Corpus dispositions:", JSON.stringify(corpusStats));
    console.log("[verify-formatter-corpus] Manual dispositions:", JSON.stringify(manualStats));

    if (racketAvailable && (corpusStats.astCompared === 0 || manualStats.astCompared === 0)) {
      console.error("[verify-formatter-corpus] FAIL: expected non-empty external AST comparisons");
      return 1;
    }

    const failed =
      corpusStats.validationFailed > 0 ||
      corpusStats.idempotenceFailed > 0 ||
      corpusStats.astMismatch > 0 ||
      manualStats.validationFailed > 0 ||
      manualStats.idempotenceFailed > 0 ||
      manualStats.astMismatch > 0;
    return failed ? 1 : 0;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

process.exitCode = main();
