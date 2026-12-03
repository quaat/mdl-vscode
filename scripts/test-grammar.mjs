import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const grammarPath = path.join(ROOT, "packages", "vscode-mdl", "syntaxes", "mdl.tmLanguage.json");
const fixturesDir = path.join(ROOT, "packages", "vscode-mdl", "test", "grammar");

if (!fs.existsSync(grammarPath)) {
  console.error(`[test-grammar] Missing grammar: ${grammarPath}`);
  process.exit(1);
}
if (!fs.existsSync(fixturesDir)) {
  console.error(`[test-grammar] Missing grammar fixtures dir: ${fixturesDir}`);
  process.exit(1);
}

const fixtures = fs
  .readdirSync(fixturesDir)
  .filter((f) => f.endsWith(".mdl"))
  .sort()
  .map((f) => path.join(fixturesDir, f));

if (fixtures.length === 0) {
  console.error(`[test-grammar] No .mdl fixtures found in ${fixturesDir}`);
  process.exit(1);
}

const binName = process.platform === "win32" ? "vscode-tmgrammar-test.cmd" : "vscode-tmgrammar-test";
const tmTestBin = path.join(ROOT, "node_modules", ".bin", binName);

execFileSync(tmTestBin, ["-g", grammarPath, ...fixtures], {
  cwd: ROOT,
  stdio: "inherit",
  shell: process.platform === "win32",
});

execFileSync(process.execPath, [path.join(ROOT, "scripts", "test-grammar-corpus.mjs")], {
  cwd: ROOT,
  stdio: "inherit",
});
