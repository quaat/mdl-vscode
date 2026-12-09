import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outFile = path.join(__dirname, "dist", "mdl-repl.js");

await esbuild.build({
  entryPoints: [path.join(__dirname, "src", "main.ts")],
  bundle: true,
  outfile: outFile,
  format: "cjs",
  platform: "node",
  target: "node20",
  banner: {
    js: "#!/usr/bin/env node",
  },
  sourcemap: false,
});

fs.chmodSync(outFile, 0o755);
console.log("[mdl-repl] Bundled dist/mdl-repl.js");
