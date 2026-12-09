import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanTypeScriptSource } from "./lib/ast-security-check.mjs";
import { verifyReleaseVersion } from "./verify-release-version.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// 1. Verify synchronized versions & exact-pinned internal deps
const version = verifyReleaseVersion({ rootDir: ROOT, checkSyncOnly: true });

// 2. Verify root devDependencies are exact-pinned (no ^, ~, *)
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
for (const field of ["dependencies", "devDependencies"]) {
  for (const [name, ver] of Object.entries(rootPkg[field] ?? {})) {
    if (ver.startsWith("^") || ver.startsWith("~") || ver === "*") {
      throw new Error(`Unpinned root ${field} '${name}': '${ver}'`);
    }
  }
}

// 3. Scan first-party src/ for forbidden APIs and raw `any` annotations
const CHILD_PROCESS_RE = /node:child_process|["']child_process["']/;
const RUNTIME_IMPORT_RE = /@mdl-tools\/runtime/;
const EXEC_SYNC_RE = /(?<!\.)\bexec(?:Sync)?\s*\(/;
const FORBIDDEN_SRC_PATTERNS = [
  /node:vm|["']vm["']/,
  /\bnew\s+Function\b/,
  /\beval\s*\(/,
  /node:worker_threads|["']worker_threads["']/,
  /node:https?|["']https?["']|node:net|["']net["']|node:dgram|["']dgram["']|node:tls|["']tls["']|node:dns|["']dns["']/,
  /\bshell\s*:\s*true\b/,
];
const STATIC_ONLY_PKGS = new Set([
  "mdl-syntax",
  "mdl-registry",
  "mdl-analysis",
  "mdl-workspace",
  "mdl-formatter",
  "mdl-lint",
  "mdl-language-server",
]);
const RAW_ANY_RE = /(?::\s*any\b|\bas\s+any\b)/;

const pkgsDir = path.join(ROOT, "packages");
const pkgDirs = fs
  .readdirSync(pkgsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const tscBin = path.join(ROOT, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");

for (const dir of pkgDirs) {
  const pkgRoot = path.join(pkgsDir, dir);
  const srcDir = path.join(pkgRoot, "src");
  const allowChildProcess = dir === "mdl-runtime";
  const staticOnly = STATIC_ONLY_PKGS.has(dir);
  if (fs.existsSync(srcDir)) {
    const stack = [srcDir];
    while (stack.length > 0) {
      const cur = stack.pop();
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile() && entry.name.endsWith(".ts")) {
          const text = fs.readFileSync(full, "utf8");
          if (!allowChildProcess && CHILD_PROCESS_RE.test(text)) {
            throw new Error(`Forbidden child_process API in ${path.relative(ROOT, full)}`);
          }
          if (allowChildProcess && EXEC_SYNC_RE.test(text)) {
            throw new Error(`Forbidden shell exec/execSync in ${path.relative(ROOT, full)}`);
          }
          if (staticOnly && RUNTIME_IMPORT_RE.test(text)) {
            throw new Error(`Static package must not import @mdl-tools/runtime: ${path.relative(ROOT, full)}`);
          }
          for (const re of FORBIDDEN_SRC_PATTERNS) {
            if (re.test(text)) {
              throw new Error(`Forbidden API pattern ${re} in ${path.relative(ROOT, full)}`);
            }
          }
          if (RAW_ANY_RE.test(text)) {
            throw new Error(`Raw 'any' type annotation/cast found in ${path.relative(ROOT, full)}`);
          }
          const astFindings = scanTypeScriptSource(full, text, { allowChildProcess, staticOnly });
          if (astFindings.length > 0) {
            const first = astFindings[0];
            throw new Error(
              `AST security violation (${first.rule}) in ${path.relative(ROOT, full)}:${first.line}:${first.column}: ${first.message}`
            );
          }
        }
      }
    }
  }

  // 4. Run tsc --noEmit per package
  execFileSync(tscBin, ["-p", "tsconfig.json", "--noEmit"], {
    cwd: pkgRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

console.log(`[lint-codebase] PASS: v${version}, ${pkgDirs.length} packages typechecked, zero forbidden APIs or raw 'any'`);
