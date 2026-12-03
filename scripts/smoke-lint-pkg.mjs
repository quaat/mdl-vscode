import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const distDir = path.join(ROOT, "dist");
fs.mkdirSync(distDir, { recursive: true });

const pkg = JSON.parse(
  fs.readFileSync(path.join(ROOT, "packages", "mdl-lint", "package.json"), "utf8")
);
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

execFileSync(
  npmBin,
  ["pack", "--workspace=packages/mdl-lint", "--pack-destination", distDir],
  { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" }
);

const tgzName = `mdl-tools-lint-${pkg.version}.tgz`;
const tgzPath = path.join(distDir, tgzName);
if (!fs.existsSync(tgzPath)) {
  throw new Error(`Expected tarball not found: ${tgzPath}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-lint-smoke-"));
try {
  fs.writeFileSync(path.join(tmp, "sample.mdl"), "<NTH>\n", "utf8");
  execFileSync(npmBin, ["install", "--no-save", "--ignore-scripts=false", tgzPath], {
    cwd: tmp,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  const binPath = path.join(
    tmp,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "mdl-lint.cmd" : "mdl-lint"
  );
  let out = "";
  try {
    execFileSync(binPath, ["--format", "json", "--fail-on", "warning", "sample.mdl"], {
      cwd: tmp,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    throw new Error("Expected mdl-lint to exit 1 on <NTH> with --fail-on warning");
  } catch (err) {
    if (err.status !== 1) throw err;
    out = err.stdout;
  }
  const report = JSON.parse(out);
  if (report.results[0].diagnostics[0].code !== "MDL-SEM-004") {
    throw new Error(`Unexpected diagnostic: ${out}`);
  }
  console.log(`[smoke-lint-pkg] PASS: ${tgzName} installed and verified`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
