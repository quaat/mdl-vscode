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
const { parse, toRacketAst } = require(path.join(ROOT, "packages", "mdl-syntax", "out", "src", "index.js"));

const STRICT = process.env.MDL_CI_STRICT === "1";

function checkRacket() {
  const res = spawnSync("racket", ["--version"], { encoding: "utf8" });
  if (res.status !== 0) return null;
  return (res.stdout || res.stderr || "").trim();
}

const racketVersion = checkRacket();
const corporaDir = path.join(ROOT, ".cache", "corpora");
const mdlRacketDir = path.join(corporaDir, "mdl_racket");

if (!racketVersion || !fs.existsSync(mdlRacketDir)) {
  const reason = !racketVersion
    ? "racket not found"
    : "corpora not fetched (run npm run fetch-corpora)";
  if (STRICT) {
    console.error(`[differential] FAIL (MDL_CI_STRICT=1): ${reason}`);
    process.exit(1);
  }
  console.log(`[differential] SKIPPED: ${reason}`);
  process.exit(0);
}

const files = collectCorpusFiles(ROOT);
if (files.length === 0) {
  if (STRICT) {
    console.error("[differential] FAIL (MDL_CI_STRICT=1): no corpus files found");
    process.exit(1);
  }
  console.log("[differential] SKIPPED: no corpus files found");
  process.exit(0);
}

// 1. Lossless & timing check on all corpus files
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const t0 = Date.now();
  const doc = parse(text);
  const dt = Date.now() - t0;
  if (dt >= 2000) {
    throw new Error(`Performance failure on ${file}: ${dt}ms >= 2000ms`);
  }
  if (!doc.tooLarge && doc.tokens.map((t) => t.text).join("") !== text) {
    throw new Error(`Lossless failure on ${file}`);
  }
}

// 2. Classify manual code blocks and check losslessness
const manualData = classifyManualBlocks(ROOT);
if (!manualData && STRICT) {
  console.error("[differential] FAIL (MDL_CI_STRICT=1): mdl_docs missing");
  process.exit(1);
}

const readerValidBlocks = manualData
  ? manualData.blocks.filter((b) => b.category === "reader-valid")
  : [];

if (manualData) {
  for (const blk of manualData.blocks) {
    const t0 = Date.now();
    const doc = parse(blk.code);
    const dt = Date.now() - t0;
    if (dt >= 2000) {
      throw new Error(`Performance failure on manual block ${blk.id}: ${dt}ms >= 2000ms`);
    }
    if (!doc.tooLarge && doc.tokens.map((t) => t.text).join("") !== blk.code) {
      throw new Error(`Lossless failure on manual block ${blk.id}`);
    }
  }
}

// 3. Run dump-ast.rkt on corpus files + temporary files for reader-valid manual blocks
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-diff-"));
const tmpManualDir = path.join(tmpDir, "manual");
fs.mkdirSync(tmpManualDir, { recursive: true });
const manualPathMap = new Map();
const allInputs = [...files];

for (let i = 0; i < readerValidBlocks.length; i++) {
  const blk = readerValidBlocks[i];
  const fpath = path.join(tmpManualDir, `blk-${i}.mdl`);
  fs.writeFileSync(fpath, blk.code, "utf8");
  manualPathMap.set(fpath, blk);
  allInputs.push(fpath);
}

const tmpList = path.join(tmpDir, "list.txt");
fs.writeFileSync(tmpList, allInputs.join("\n") + "\n", "utf8");

let stdout;
try {
  stdout = execFileSync(
    "racket",
    [path.join(ROOT, "conformance", "racket", "dump-ast.rkt"), mdlRacketDir, tmpList],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  );
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const racketLines = stdout
  .trim()
  .split("\n")
  .filter((l) => l.trim().length > 0)
  .map((l) => JSON.parse(l));

// Fail-closed inventory verification: exact count & no duplicates
if (racketLines.length !== allInputs.length) {
  console.error(
    `[differential] FAIL: expected ${allInputs.length} results from dump-ast.rkt, got ${racketLines.length}`
  );
  process.exit(1);
}
const seenFiles = new Set();
for (const entry of racketLines) {
  if (seenFiles.has(entry.file)) {
    console.error(`[differential] FAIL: duplicate result for ${entry.file}`);
    process.exit(1);
  }
  seenFiles.add(entry.file);
}

function firstDiff(a, b, p = "$") {
  if (Object.is(a, b)) return null;
  if (typeof a !== typeof b || a === null || b === null) {
    return `${p}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      return `${p}: array vs non-array`;
    }
    if (a.length !== b.length) {
      return `${p}.length: ${a.length} !== ${b.length}`;
    }
    for (let i = 0; i < a.length; i++) {
      const d = firstDiff(a[i], b[i], `${p}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (typeof a === "object") {
    const keysA = Object.keys(a).sort();
    const keysB = Object.keys(b).sort();
    if (keysA.join(",") !== keysB.join(",")) {
      return `${p} keys: ${keysA.join(",")} !== ${keysB.join(",")}`;
    }
    for (const k of keysA) {
      const d = firstDiff(a[k], b[k], `${p}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return `${p}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`;
}

const RACKET_ERROR_DIVERGENCE_MAP = [
  { pattern: /\.\.name: LVAL argument/, id: "D-03" },
  { pattern: /unexpected closing delimiter/, id: "D-04" },
  { pattern: /empty local reference/, id: "D-03" },
  { pattern: /#DECL requires a parenthesized payload/, id: "D-02" },
];

// Strengthened error category matching when both sides fail
const ERROR_CATEGORY_PAIRS = [
  { racket: /unterminated string literal/, ours: /Unterminated string/i },
  { racket: /unclosed delimiter/, ours: /Unclosed '/i },
  { racket: /unexpected closing delimiter/, ours: /Unexpected closing delimiter/i },
  { racket: /unterminated (?:MDL escape|CHARACTER)/, ours: /Unterminated (?:backslash escape|CHARACTER)/i },
  { racket: /comment without an MDL object/, ours: /Comment without an MDL object/i },
  { racket: /empty local reference/, ours: /empty local reference|LVal without/i },
  { racket: /#DECL requires/, ours: /#DECL requires|Typed without/i },
];

const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "sources.lock.json"), "utf8"));

const counts = {
  agree: 0,
  "racket-error-we-diagnose": 0,
  "racket-error-documented-divergence": 0,
  MISMATCH: 0,
};
const details = [];
const manualCounts = {
  agree: 0,
  "racket-error-we-diagnose": 0,
  "racket-error-documented-divergence": 0,
  MISMATCH: 0,
};

for (const rEntry of racketLines) {
  const manualBlk = manualPathMap.get(rEntry.file);
  const label = manualBlk
    ? `manual:${manualBlk.id}`
    : path.relative(corporaDir, rEntry.file).replace(/\\/g, "/");
  const text = manualBlk ? manualBlk.code : fs.readFileSync(rEntry.file, "utf8");
  const doc = parse(text);
  const proj = toRacketAst(doc, text);

  let category;
  let note = "";

  if (rEntry.ok && proj.ok) {
    const diff = firstDiff(rEntry.nodes, proj.nodes);
    if (!diff) {
      category = "agree";
    } else {
      category = "MISMATCH";
      note = `AST differs at ${diff} (divergences=[${proj.divergences.join(",")}])`;
    }
  } else if (!rEntry.ok && !proj.ok) {
    const lineMatch = rEntry.line === proj.error?.line;
    const catPair = ERROR_CATEGORY_PAIRS.find((p) => p.racket.test(rEntry.error));
    const catMatch = !catPair || catPair.ours.test(proj.error?.message ?? "");
    if (lineMatch && catMatch) {
      category = "racket-error-we-diagnose";
    } else {
      category = "MISMATCH";
      note = `Error differs: racket=${rEntry.line} (${rEntry.error}), ours=${proj.error?.line} (${proj.error?.message})`;
    }
  } else if (!rEntry.ok && proj.ok) {
    const matched = RACKET_ERROR_DIVERGENCE_MAP.find(
      (m) =>
        m.pattern.test(rEntry.error) &&
        proj.divergenceSites.some((s) => s.id === m.id && s.line === rEntry.line)
    );
    if (matched) {
      category = "racket-error-documented-divergence";
      note = `Matched ${matched.id} at line ${rEntry.line}: ${rEntry.error}`;
    } else {
      category = "MISMATCH";
      note = `Racket failed at line ${rEntry.line} (${rEntry.error}), no matching divergence site on that line`;
    }
  } else {
    category = "MISMATCH";
    note = `Racket ok, ours failed at line ${proj.error?.line}: ${proj.error?.message}`;
  }

  if (manualBlk) {
    manualCounts[category] += 1;
  } else {
    counts[category] += 1;
    details.push({ file: label, category, ...(note ? { note } : {}) });
  }
  if (category === "MISMATCH") {
    details.push({ file: label, category, note });
  }
}

const evidenceDir = path.join(ROOT, "docs", "evidence", "M1.1");
fs.mkdirSync(evidenceDir, { recursive: true });
const summary = {
  racketVersion,
  corpora: Object.fromEntries(Object.entries(lock.sources).map(([k, v]) => [k, v.commit])),
  totalCorpusFiles: files.length,
  totalManualReaderValidBlocks: readerValidBlocks.length,
  manualClassificationCounts: manualData?.counts ?? {},
  corpusCounts: counts,
  manualBlockCounts: manualCounts,
  mismatches: details.filter((d) => d.category === "MISMATCH"),
  files: details,
};
fs.writeFileSync(
  path.join(evidenceDir, "differential-summary.json"),
  JSON.stringify(summary, null, 2) + "\n",
  "utf8"
);

console.log(
  `[differential] Checked ${files.length} corpus files + ${readerValidBlocks.length} reader-valid manual blocks:`
);
console.log("Corpus:", JSON.stringify(counts));
console.log("Manual reader-valid blocks:", JSON.stringify(manualCounts));

if (counts.MISMATCH > 0 || manualCounts.MISMATCH > 0) {
  console.error("MISMATCHES:");
  for (const m of summary.mismatches.slice(0, 15)) {
    console.error(`  ${m.file}: ${m.note}`);
  }
  process.exit(1);
}
