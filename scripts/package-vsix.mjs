import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const pkgDir = path.join(ROOT, "packages", "vscode-mdl");
const distDir = path.join(ROOT, "dist");
fs.mkdirSync(distDir, { recursive: true });

const outFile = path.join(distDir, "mdl-language-0.1.0.vsix");
const vsceBin = path.join(ROOT, "node_modules", ".bin", process.platform === "win32" ? "vsce.cmd" : "vsce");

execFileSync(vsceBin, ["package", "--no-dependencies", "-o", outFile], {
  cwd: pkgDir,
  stdio: "inherit",
  shell: process.platform === "win32",
});
console.log(`[package-vsix] Created ${path.relative(ROOT, outFile)}`);
