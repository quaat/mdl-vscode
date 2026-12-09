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
  fs.readFileSync(path.join(ROOT, "packages", "mdl-test", "package.json"), "utf8")
);
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

execFileSync(
  npmBin,
  ["pack", "--workspace=packages/mdl-test", "--pack-destination", distDir],
  { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" }
);

const tgzName = `mdl-tools-test-${pkg.version}.tgz`;
const tgzPath = path.join(distDir, tgzName);
if (!fs.existsSync(tgzPath)) {
  throw new Error(`Expected tarball not found: ${tgzPath}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-test-smoke-"));
try {
  execFileSync(npmBin, ["install", "--no-save", "--ignore-scripts=false", tgzPath], {
    cwd: tmp,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  const binPath = path.join(
    tmp,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "mdl-test.cmd" : "mdl-test"
  );

  const verOut = execFileSync(binPath, ["--version"], {
    cwd: tmp,
    encoding: "utf8",
    shell: process.platform === "win32",
  }).trim();
  if (verOut !== pkg.version) {
    throw new Error(`Expected version '${pkg.version}', got '${verOut}'`);
  }

  const wsDir = path.join(tmp, "proj");
  fs.mkdirSync(path.join(wsDir, "tests"), { recursive: true });
  fs.writeFileSync(
    path.join(wsDir, "mdl.project.json"),
    JSON.stringify({ schemaVersion: 1, profile: "mdl-racket", testFramework: "native" }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(wsDir, "tests", "smoke.test.mdl"),
    '#lang mdl\n<DEFINE T-OK () <TEST-ASSERT-EQ 4 <+ 2 2>>>\n<TEST-REGISTER "ok" ,T-OK>\n',
    "utf8"
  );

  const listOut = execFileSync(binPath, ["--list", "--reporter", "json", wsDir], {
    cwd: tmp,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const listJson = JSON.parse(listOut);
  if (listJson.tests?.[0]?.name !== "ok") {
    throw new Error(`Unexpected static --list output: ${listOut}`);
  }

  const mdlRacketDir = process.env.MDL_RACKET_DIR;
  if (mdlRacketDir || process.env.MDL_REQUIRE_TESTING === "1") {
    const args = ["--reporter", "json"];
    if (mdlRacketDir) args.push("--mdl-racket", mdlRacketDir);
    args.push(wsDir);
    const runOut = execFileSync(binPath, args, {
      cwd: tmp,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    const runJson = JSON.parse(runOut);
    if (runJson.summary?.passed !== 1 || runJson.exitCode !== 0) {
      throw new Error(`Unexpected native run output: ${runOut}`);
    }
  }

  console.log(`[smoke-test-pkg] PASS: ${tgzName} installed and verified`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
