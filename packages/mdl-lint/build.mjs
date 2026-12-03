import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outFile = path.join(__dirname, "dist", "cli.js");
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));

await esbuild.build({
  entryPoints: [path.join(__dirname, "src", "cli.ts")],
  bundle: true,
  outfile: outFile,
  format: "cjs",
  platform: "node",
  target: "node20",
  define: {
    __MDL_LINT_VERSION__: JSON.stringify(pkg.version),
  },
  banner: {
    js: "#!/usr/bin/env node",
  },
  sourcemap: false,
});

fs.chmodSync(outFile, 0o755);
console.log("[mdl-lint] Bundled dist/cli.js");
