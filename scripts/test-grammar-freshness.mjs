import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateGrammarText } from "./build-grammar.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const outPath = path.join(ROOT, "packages", "vscode-mdl", "syntaxes", "mdl.tmLanguage.json");

const expected = generateGrammarText();
const actual = fs.readFileSync(outPath, "utf8");
if (expected !== actual) {
  console.error("[grammar-freshness] FAIL: mdl.tmLanguage.json is stale. Run npm run build.");
  process.exit(1);
}
console.log("[grammar-freshness] PASS: mdl.tmLanguage.json matches spec.ts");
