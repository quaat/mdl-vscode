import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "sources.lock.json"), "utf8"));
const corporaDir = path.join(ROOT, ".cache", "corpora");
fs.mkdirSync(corporaDir, { recursive: true });

function git(cwd, args) {
  return execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

for (const [name, entry] of Object.entries(lock.sources)) {
  const targetDir = path.join(corporaDir, name);
  const expectedSha = entry.commit;

  if (fs.existsSync(path.join(targetDir, ".git"))) {
    const head = git(targetDir, ["rev-parse", "HEAD"]);
    if (head === expectedSha) {
      console.log(`[fetch-corpora] ${name}: already at ${expectedSha}`);
      continue;
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
  }

  fs.mkdirSync(targetDir, { recursive: true });
  console.log(`[fetch-corpora] ${name}: fetching ${expectedSha} from ${entry.url}`);
  git(targetDir, ["init"]);
  git(targetDir, ["remote", "add", "origin", entry.url]);
  git(targetDir, ["fetch", "--depth", "1", "origin", expectedSha]);
  git(targetDir, ["checkout", "-q", "FETCH_HEAD"]);

  const actualSha = git(targetDir, ["rev-parse", "HEAD"]);
  if (actualSha !== expectedSha) {
    throw new Error(`SHA mismatch for ${name}: expected ${expectedSha}, got ${actualSha}`);
  }
  console.log(`[fetch-corpora] ${name}: verified ${actualSha}`);
}
