import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const pkgDir = path.join(ROOT, "packages", "vscode-mdl");
const distDir = path.join(ROOT, "dist");
fs.mkdirSync(distDir, { recursive: true });

const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
const outFile = path.join(distDir, `${pkg.name}-${pkg.version}.vsix`);
const vsceBin = path.join(ROOT, "node_modules", ".bin", process.platform === "win32" ? "vsce.cmd" : "vsce");

execFileSync(vsceBin, ["package", "--no-dependencies", "-o", outFile], {
  cwd: pkgDir,
  stdio: "inherit",
  shell: process.platform === "win32",
});
console.log(`[package-vsix] Created ${path.relative(ROOT, outFile)}`);
