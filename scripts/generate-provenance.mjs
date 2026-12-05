import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const lockPath = path.join(ROOT, "sources.lock.json");
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const ver = rootPkg.version;
const outPath = process.argv[2]
  ? path.resolve(ROOT, process.argv[2])
  : path.join(ROOT, "dist", "PROVENANCE.json");

const expectedArtifacts = [
  `mdl-language-${ver}.vsix`,
  `mdl-tools-lint-${ver}.tgz`,
  `mdl-tools-language-server-${ver}.tgz`,
  `mdl-tools-formatter-${ver}.tgz`,
];
const artifacts = {};
for (const name of expectedArtifacts) {
  const full = path.join(ROOT, "dist", name);
  if (fs.existsSync(full)) {
    const hash = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    artifacts[name] = { sha256: hash, bytes: fs.statSync(full).size };
  }
}

const sourcesLock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
const provenance = {
  version: ver,
  tag: process.env.GITHUB_REF_NAME ?? null,
  commit: process.env.GITHUB_SHA ?? null,
  node: process.version,
  artifacts,
  sourcesLock,
  generatedAt: new Date().toISOString(),
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(provenance, null, 2)}\n`, "utf8");
console.log(`[generate-provenance] Wrote ${path.relative(ROOT, outPath)}`);
