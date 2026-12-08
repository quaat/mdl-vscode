import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

await esbuild.build({
  entryPoints: [path.join(__dirname, "src", "extension.ts")],
  bundle: true,
  outfile: path.join(__dirname, "dist", "extension.js"),
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node20",
  sourcemap: false,
});
console.log("[vscode-mdl] Bundled dist/extension.js");

await esbuild.build({
  entryPoints: [path.resolve(__dirname, "..", "mdl-debug-adapter", "src", "cli.ts")],
  bundle: true,
  outfile: path.join(__dirname, "dist", "debugAdapter.js"),
  format: "cjs",
  platform: "node",
  target: "node20",
  sourcemap: false,
});
console.log("[vscode-mdl] Bundled dist/debugAdapter.js");

const lspSrc = path.resolve(__dirname, "..", "mdl-language-server", "dist", "server.js");
const lspDst = path.join(__dirname, "dist", "server.js");
if (!fs.existsSync(lspSrc)) {
  throw new Error(`Missing bundled language server at ${lspSrc}. Build @mdl-tools/language-server first.`);
}
fs.copyFileSync(lspSrc, lspDst);
console.log("[vscode-mdl] Copied dist/server.js");
