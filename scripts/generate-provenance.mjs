import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const lockPath = path.join(ROOT, "sources.lock.json");
const outPath = process.argv[2]
  ? path.resolve(ROOT, process.argv[2])
  : path.join(ROOT, "dist", "PROVENANCE.json");

const sourcesLock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
const provenance = {
  tag: process.env.GITHUB_REF_NAME ?? null,
  commit: process.env.GITHUB_SHA ?? null,
  node: process.version,
  sourcesLock,
  generatedAt: new Date().toISOString(),
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(provenance, null, 2)}\n`, "utf8");
console.log(`[generate-provenance] Wrote ${path.relative(ROOT, outPath)}`);
