import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packageEmacs } from "./package-emacs.mjs";
import { listTgzEntries } from "./verify-package-contents.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const version = pkg.version;
const outPath = packageEmacs({ rootDir: ROOT });
const entries = listTgzEntries(outPath);

const prefix = `mdl-emacs-${version}/`;
for (const req of [
  `${prefix}mdl-mode.el`,
  `${prefix}inferior-mdl-mode.el`,
  `${prefix}Makefile`,
  `${prefix}README.md`,
  `${prefix}LICENSE`,
  `${prefix}tests/mdl-mode-test.el`,
]) {
  if (!entries.includes(req)) {
    throw new Error(`mdl-emacs archive missing required entry: ${req}`);
  }
}

const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-emacs-smoke-"));
const extractRoot = path.join(baseTmp, "emacs archive α");
const fakeHome = path.join(baseTmp, "home");
fs.mkdirSync(extractRoot, { recursive: true });
fs.mkdirSync(fakeHome, { recursive: true });

try {
  // Extract using tar into cwd so non-ASCII directory names work cleanly across Windows/POSIX
  execFileSync("tar", ["-xzf", outPath], { cwd: extractRoot, stdio: "inherit" });
  const unpackedDir = path.join(extractRoot, `mdl-emacs-${version}`);
  if (!fs.existsSync(path.join(unpackedDir, "mdl-mode.el"))) {
    throw new Error(`Unpacked directory missing mdl-mode.el: ${unpackedDir}`);
  }

  const emacsCheck = spawnSync("emacs", ["--version"], { encoding: "utf8" });
  if (emacsCheck.status === 0) {
    // Run byte-compile + offline ERT tests in clean extracted archive without monorepo checkout
    const env = { ...process.env, HOME: fakeHome };
    execFileSync("make", ["compile", "test-offline"], {
      cwd: unpackedDir,
      env,
      stdio: "inherit",
    });
    if (process.env.MDL_RACKET_DIR && process.env.MDL_REPL_BIN) {
      execFileSync("make", ["test-live"], {
        cwd: unpackedDir,
        env: { ...env, MDL_REPL: process.env.MDL_REPL_BIN },
        stdio: "inherit",
      });
    }
  } else {
    console.log("[smoke-emacs-pkg] NOTE: emacs not installed locally; archive extraction & manifest verified");
  }

  console.log(`[smoke-emacs-pkg] PASS: mdl-emacs-${version}.tar.gz verified in clean environment`);
} finally {
  fs.rmSync(baseTmp, { recursive: true, force: true });
}
