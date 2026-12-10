import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(import.meta.dirname, "..");

export function generateProvenance({
  rootDir = DEFAULT_ROOT,
  distDir = path.join(rootDir, "dist"),
  outPath = path.join(distDir, "PROVENANCE.json"),
  env = process.env,
} = {}) {
  const lockPath = path.join(rootDir, "sources.lock.json");
  const compatPath = path.join(rootDir, "runtime-compatibility.json");
  if (!fs.existsSync(compatPath)) {
    throw new Error(`Missing runtime-compatibility.json at ${compatPath}`);
  }
  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const ver = rootPkg.version;

  const expectedArtifacts = [
    `mdl-language-${ver}.vsix`,
    `mdl-tools-lint-${ver}.tgz`,
    `mdl-tools-language-server-${ver}.tgz`,
    `mdl-tools-formatter-${ver}.tgz`,
    `mdl-tools-test-${ver}.tgz`,
  ];

  const artifacts = {};
  for (const name of expectedArtifacts) {
    const full = path.join(distDir, name);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing expected release artifact for provenance: ${full}`);
    }
    const buf = fs.readFileSync(full);
    const hash = crypto.createHash("sha256").update(buf).digest("hex");
    artifacts[name] = { sha256: hash, bytes: buf.length };
  }

  const sourcesLock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const runtimeCompatibility = JSON.parse(fs.readFileSync(compatPath, "utf8"));
  const lockOracleCommit = sourcesLock.sources?.mdl_racket?.commit;
  const compatOracleCommit = runtimeCompatibility.runtimes?.readerOracle?.commit;
  if (lockOracleCommit && lockOracleCommit !== compatOracleCommit) {
    throw new Error(
      `runtime-compatibility.json readerOracle.commit (${compatOracleCommit}) does not match sources.lock.json mdl_racket.commit (${lockOracleCommit})`
    );
  }
  const repo = env.GITHUB_REPOSITORY ?? null;
  const runId = env.GITHUB_RUN_ID ?? null;
  const provenance = {
    schemaVersion: 1,
    version: ver,
    tag: env.GITHUB_REF_NAME ?? null,
    commit: env.GITHUB_SHA ?? null,
    workflowRun: runId
      ? {
          id: runId,
          attempt: env.GITHUB_RUN_ATTEMPT ?? null,
          url: repo ? `https://github.com/${repo}/actions/runs/${runId}` : null,
        }
      : null,
    toolchains: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    artifacts,
    sourcesLock,
    runtimeCompatibility,
    generatedAt: new Date().toISOString(),
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(provenance, null, 2)}\n`, "utf8");
  return provenance;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outArg = process.argv[2] ? path.resolve(DEFAULT_ROOT, process.argv[2]) : undefined;
  generateProvenance(outArg ? { outPath: outArg } : {});
  console.log(`[generate-provenance] Wrote ${path.relative(DEFAULT_ROOT, outArg ?? path.join(DEFAULT_ROOT, "dist", "PROVENANCE.json"))}`);
}
