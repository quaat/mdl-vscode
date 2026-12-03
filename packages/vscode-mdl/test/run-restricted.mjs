import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { downloadAndUnzipVSCode } from "@vscode/test-electron";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(__dirname, "..");

const exePath = await downloadAndUnzipVSCode({ version: "1.90.2" });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-restricted-"));
const wsDir = path.join(tmp, "workspace");
const userDir = path.join(tmp, "user-data");
const extDir = path.join(tmp, "extensions");
fs.mkdirSync(wsDir, { recursive: true });
fs.mkdirSync(path.join(userDir, "User"), { recursive: true });
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(
  path.join(userDir, "User", "settings.json"),
  JSON.stringify({
    "security.workspace.trust.enabled": true,
    "security.workspace.trust.startupPrompt": "never",
    "security.workspace.trust.emptyWindow": false,
  }),
  "utf8"
);
fs.writeFileSync(path.join(wsDir, "sample.mdl"), "<DEFINE FOO ()\n  1>\n", "utf8");

const launchArgs = [
  wsDir,
  "--no-sandbox",
  "--disable-gpu-sandbox",
  "--disable-updates",
  "--skip-welcome",
  "--skip-release-notes",
  "--no-cached-data",
  `--user-data-dir=${userDir}`,
  `--extensions-dir=${extDir}`,
  `--extensionDevelopmentPath=${pkgDir}`,
  `--extensionTestsPath=${path.join(pkgDir, "out", "test", "integration", "restricted-runner.js")}`,
];
if (process.platform === "linux" && !process.env.DISPLAY && process.env.WAYLAND_DISPLAY) {
  launchArgs.push("--ozone-platform=wayland", "--disable-gpu");
} else {
  launchArgs.push("--disable-gpu");
}

try {
  const res = spawnSync(exePath, launchArgs, {
    stdio: "inherit",
    shell: process.platform === "win32" && exePath.endsWith(".cmd"),
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
