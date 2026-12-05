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
  fs.readFileSync(path.join(ROOT, "packages", "mdl-formatter", "package.json"), "utf8")
);
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

execFileSync(
  npmBin,
  ["pack", "--workspace=packages/mdl-formatter", "--pack-destination", distDir],
  { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" }
);

const tgzName = `mdl-tools-formatter-${pkg.version}.tgz`;
const tgzPath = path.join(distDir, tgzName);
if (!fs.existsSync(tgzPath)) {
  throw new Error(`Expected tarball not found: ${tgzPath}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-fmt-smoke-"));
try {
  const sample = path.join(tmp, "sample.mdl");
  fs.writeFileSync(sample, "<DEFINE A ()\n1>\n", "utf8");

  execFileSync(npmBin, ["install", "--no-save", "--ignore-scripts=false", tgzPath], {
    cwd: tmp,
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  const binPath = path.join(
    tmp,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "mdl-fmt.cmd" : "mdl-fmt"
  );

  const verOut = execFileSync(binPath, ["--version"], {
    cwd: tmp,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (verOut.trim() !== pkg.version) {
    throw new Error(`Expected mdl-fmt --version '${pkg.version}', got '${verOut.trim()}'`);
  }

  let checkStatus = 0;
  try {
    execFileSync(binPath, ["--check", "sample.mdl"], {
      cwd: tmp,
      stdio: "pipe",
      shell: process.platform === "win32",
    });
  } catch (err) {
    checkStatus = err.status ?? 0;
  }
  if (checkStatus !== 1) {
    throw new Error(`Expected mdl-fmt --check to exit 1 on unformatted file, got ${checkStatus}`);
  }

  execFileSync(binPath, ["--write", "sample.mdl"], {
    cwd: tmp,
    stdio: "pipe",
    shell: process.platform === "win32",
  });
  const formatted = fs.readFileSync(sample, "utf8");
  if (formatted !== "<DEFINE A ()\n  1>\n") {
    throw new Error(`Unexpected formatted output: ${JSON.stringify(formatted)}`);
  }

  const stdinOut = execFileSync(binPath, ["--stdin"], {
    cwd: tmp,
    input: "<DEFINE B ()\n2>\n",
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (stdinOut !== "<DEFINE B ()\n  2>\n") {
    throw new Error(`Unexpected --stdin output: ${JSON.stringify(stdinOut)}`);
  }

  console.log(`[smoke-fmt-pkg] PASS: ${tgzName} installed and verified`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
