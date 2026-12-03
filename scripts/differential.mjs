import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { collectCorpusFiles, collectManualCodeBlocks } from "./corpus-files.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { parse, toRacketAst } = require(path.join(ROOT, "packages", "mdl-syntax", "out", "src", "index.js"));

function checkRacket() {
  const res = spawnSync("racket", ["--version"], { encoding: "utf8" });
  if (res.status !== 0) return null;
  return (res.stdout || res.stderr || "").trim();
}

const racketVersion = checkRacket();
const corporaDir = path.join(ROOT, ".cache", "corpora");
const mdlRacketDir = path.join(corporaDir, "mdl_racket");

if (!racketVersion || !fs.existsSync(mdlRacketDir)) {
  console.log(
    `[differential] SKIPPED: ${!racketVersion ? "racket not found" : "corpora not fetched (run npm run fetch-corpora)"}`
  );
  process.exit(0);
}

const files = collectCorpusFiles(ROOT);
if (files.length === 0) {
  console.log("[differential] SKIPPED: no corpus files found");
  process.exit(0);
}

// 1. Lossless & timing check on all corpus files + manual code blocks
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

const manualBlocks = collectManualCodeBlocks(ROOT);
for (const blk of manualBlocks) {
  const t0 = Date.now();
  const doc = parse(blk.code);
  const dt = Date.now() - t0;
  if (dt >= 2000) {
    throw new Error(`Performance failure on manual block in ${blk.file}: ${dt}ms`);
  }
  if (!doc.tooLarge && doc.tokens.map((t) => t.text).join("") !== blk.code) {
    throw new Error(`Lossless failure on manual block in ${blk.file}`);
  }
}

// 2. Run dump-ast.rkt
const tmpList = path.join(os.tmpdir(), `mdl-corpus-${process.pid}.txt`);
fs.writeFileSync(tmpList, files.join("\n") + "\n", "utf8");
let stdout;
try {
  stdout = execFileSync(
    "racket",
    [path.join(ROOT, "conformance", "racket", "dump-ast.rkt"), mdlRacketDir, tmpList],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  );
} finally {
  fs.rmSync(tmpList, { force: true });
}

const racketLines = stdout.trim().split("\n").map((l) => JSON.parse(l));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "sources.lock.json"), "utf8"));

const counts = {
  agree: 0,
  "racket-error-we-diagnose": 0,
  "racket-error-documented-divergence": 0,
  MISMATCH: 0,
};
const details = [];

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
];

for (const rEntry of racketLines) {
  const rel = path.relative(corporaDir, rEntry.file).replace(/\\/g, "/");
  const text = fs.readFileSync(rEntry.file, "utf8");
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
    if (rEntry.line === proj.error?.line) {
      category = "racket-error-we-diagnose";
    } else {
      category = "MISMATCH";
      note = `Error line differs: racket=${rEntry.line} (${rEntry.error}), ours=${proj.error?.line} (${proj.error?.message})`;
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

  counts[category] += 1;
  details.push({ file: rel, category, ...(note ? { note } : {}) });
}

const evidenceDir = path.join(ROOT, "docs", "evidence", "M1");
fs.mkdirSync(evidenceDir, { recursive: true });
const summary = {
  racketVersion,
  corpora: Object.fromEntries(Object.entries(lock.sources).map(([k, v]) => [k, v.commit])),
  totalFiles: racketLines.length,
  manualCodeBlocksChecked: manualBlocks.length,
  counts,
  mismatches: details.filter((d) => d.category === "MISMATCH"),
  files: details,
};
fs.writeFileSync(
  path.join(evidenceDir, "differential-summary.json"),
  JSON.stringify(summary, null, 2) + "\n",
  "utf8"
);

console.log(`[differential] Checked ${racketLines.length} corpus files + ${manualBlocks.length} manual blocks:`);
console.log(JSON.stringify(counts, null, 2));
if (counts.MISMATCH > 0) {
  console.error("MISMATCHES:");
  for (const m of summary.mismatches.slice(0, 15)) {
    console.error(`  ${m.file}: ${m.note}`);
  }
  process.exit(1);
}
