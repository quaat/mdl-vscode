import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { collectCorpusFiles } from "./corpus-files.mjs";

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

function main() {
  const files = collectCorpusFiles(ROOT);
  if (files.length === 0) {
    if (STRICT) {
      console.error("[verify-formatter-corpus] FAIL (MDL_CI_STRICT=1): no corpus files found");
      return 1;
    }
    console.log("[verify-formatter-corpus] SKIPPED: no corpus files found");
    return 0;
  }

  let formatted = 0;
  let unchanged = 0;
  let abstained = 0;
  let validationFailed = 0;
  let idempotenceFailed = 0;
  const pairs = [];

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-fmt-corpus-"));
  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const rel = path.relative(ROOT, file);
      const text = fs.readFileSync(file, "utf8");
      const res = formatDocument(text);

      if (res.status === "validation-failed") {
        validationFailed += 1;
        console.error(`[verify-formatter-corpus] validation-failed on ${rel}: ${res.reason}`);
        continue;
      }
      if (res.status === "abstained") {
        abstained += 1;
        continue;
      }
      if (res.status === "formatted") formatted += 1;
      else unchanged += 1;

      const r2 = formatDocument(res.text);
      if (r2.status !== "unchanged" || r2.changed) {
        idempotenceFailed += 1;
        console.error(`[verify-formatter-corpus] idempotence failure on ${rel} (status=${r2.status})`);
      }

      if (res.changed) {
        const origCopy = path.join(tmpDir, `${i}.orig.mdl`);
        const fmtCopy = path.join(tmpDir, `${i}.fmt.mdl`);
        fs.writeFileSync(origCopy, text, "utf8");
        fs.writeFileSync(fmtCopy, res.text, "utf8");
        pairs.push({ rel, origCopy, fmtCopy });
      }
    }

    const coverage = ((formatted + unchanged) / files.length) * 100;
    console.log(
      `[verify-formatter-corpus] files=${files.length} formatted=${formatted} unchanged=${unchanged} abstained=${abstained} coverage=${coverage.toFixed(1)}%`
    );

    if (validationFailed > 0 || idempotenceFailed > 0 || coverage < 90) {
      console.error(
        `[verify-formatter-corpus] FAIL: validationFailed=${validationFailed}, idempotenceFailed=${idempotenceFailed}, coverage=${coverage.toFixed(1)}%`
      );
      return 1;
    }

    const racketVer = checkRacket();
    const mdlRacketDir = path.join(ROOT, ".cache", "corpora", "mdl_racket");
    if (!racketVer || !fs.existsSync(mdlRacketDir)) {
      if (REQUIRE_RACKET) {
        console.error("[verify-formatter-corpus] FAIL (MDL_FORMATTER_REQUIRE_RACKET=1): racket or mdl_racket missing");
        return 1;
      }
      console.log("[verify-formatter-corpus] SKIPPED Racket AST check (racket or mdl_racket unavailable)");
      return 0;
    }

    const listPath = path.join(tmpDir, "list.txt");
    const allPaths = pairs.flatMap((p) => [p.origCopy, p.fmtCopy]);
    fs.writeFileSync(listPath, allPaths.join("\n") + (allPaths.length ? "\n" : ""), "utf8");

    let astMismatches = 0;
    let astCompared = 0;
    let astSkippedUnreadable = 0;

    if (allPaths.length > 0) {
      const stdout = execFileSync(
        "racket",
        [path.join(ROOT, "conformance", "racket", "dump-ast.rkt"), mdlRacketDir, listPath],
        { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
      );
      const byFile = new Map();
      for (const line of stdout.trim().split("\n").filter(Boolean)) {
        const parsed = JSON.parse(line);
        byFile.set(parsed.file, parsed);
      }

      for (const pair of pairs) {
        const a = byFile.get(pair.origCopy);
        const b = byFile.get(pair.fmtCopy);
        if (!a || !b) {
          astMismatches += 1;
          console.error(`[verify-formatter-corpus] Missing dump-ast output for ${pair.rel}`);
          continue;
        }
        if (!a.ok && !b.ok) {
          astSkippedUnreadable += 1;
          continue;
        }
        if (
          a.ok !== b.ok ||
          !Array.isArray(a.nodes) ||
          !Array.isArray(b.nodes) ||
          JSON.stringify(stripSpans(a.nodes)) !== JSON.stringify(stripSpans(b.nodes))
        ) {
          astMismatches += 1;
          console.error(`[verify-formatter-corpus] Racket AST mismatch on ${pair.rel}`);
        } else {
          astCompared += 1;
        }
      }
    }

    console.log(
      `[verify-formatter-corpus] Racket AST check: compared=${astCompared}, skippedUnreadable=${astSkippedUnreadable}, mismatches=${astMismatches}`
    );
    return astMismatches > 0 ? 1 : 0;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

process.exitCode = main();
