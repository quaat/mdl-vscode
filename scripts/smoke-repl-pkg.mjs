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
  fs.readFileSync(path.join(ROOT, "packages", "mdl-repl", "package.json"), "utf8")
);
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

execFileSync(
  npmBin,
  ["pack", "--workspace=packages/mdl-repl", "--pack-destination", distDir],
  { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" }
);

const tgzName = `mdl-tools-repl-${pkg.version}.tgz`;
const tgzPath = path.join(distDir, tgzName);
if (!fs.existsSync(tgzPath)) {
  throw new Error(`Expected tarball not found: ${tgzPath}`);
}

// Clean environment: isolated temp dir (with space & non-ASCII), isolated HOME, no checkout
const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-repl-smoke-"));
const tmp = path.join(baseTmp, "dir with spaces α");
const fakeHome = path.join(baseTmp, "home");
fs.mkdirSync(tmp, { recursive: true });
fs.mkdirSync(fakeHome, { recursive: true });
const cleanEnv = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome };

try {
  execFileSync(npmBin, ["install", "--no-save", "--ignore-scripts=false", tgzPath], {
    cwd: tmp,
    env: cleanEnv,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  const binPath = path.join(
    tmp,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "mdl-repl.cmd" : "mdl-repl"
  );
  if (!fs.existsSync(binPath)) {
    throw new Error(`Expected installed binary shim missing: ${binPath}`);
  }
  const entryJs = path.join(tmp, "node_modules", "@mdl-tools", "repl", "dist", "mdl-repl.js");

  const verOut = execFileSync(process.execPath, [entryJs, "--version"], {
    cwd: tmp,
    env: cleanEnv,
    encoding: "utf8",
  }).trim();
  if (!verOut.includes(pkg.version)) {
    throw new Error(`Expected version '${pkg.version}' in '${verOut}'`);
  }

  const formOut = execFileSync(process.execPath, [entryJs, "--form-at", "2"], {
    cwd: tmp,
    env: cleanEnv,
    input: "<+ 1 2>\n",
    encoding: "utf8",
  }).trim();
  const formJson = JSON.parse(formOut);
  if (!formJson.ok || formJson.source !== "<+ 1 2>") {
    throw new Error(`Unexpected --form-at output: ${formOut}`);
  }

  const mdlRacketDir = process.env.MDL_RACKET_DIR;
  if (mdlRacketDir || process.env.MDL_REQUIRE_LISTENER === "1") {
    const runtimeArgs = mdlRacketDir ? ["--mdl-racket-path", mdlRacketDir] : [];
    const checkOut = execFileSync(process.execPath, [entryJs, "--check", ...runtimeArgs], {
      cwd: tmp,
      env: cleanEnv,
      encoding: "utf8",
    });
    if (!checkOut.includes("OK")) {
      throw new Error(`Unexpected mdl-repl --check output: ${checkOut}`);
    }

    const replOut = execFileSync(process.execPath, [entryJs, "--no-banner", "--no-prompt", ...runtimeArgs], {
      cwd: tmp,
      env: cleanEnv,
      input: "<+ 20 22>\n:quit\n",
      encoding: "utf8",
    });
    if (!replOut.includes("42")) {
      throw new Error(`Expected '42' from mdl-repl live evaluation, got:\n${replOut}`);
    }
  }

  console.log(`[smoke-repl-pkg] PASS: ${tgzName} installed and verified in clean environment`);
} finally {
  fs.rmSync(baseTmp, { recursive: true, force: true });
}
