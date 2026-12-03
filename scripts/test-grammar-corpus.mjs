import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { collectCorpusFiles } from "./corpus-files.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

const vsctm = require("vscode-textmate");
const oniguruma = require("vscode-oniguruma");
const { parse } = require(path.join(ROOT, "packages", "mdl-syntax", "out", "src", "index.js"));

async function main() {
  const wasmBin = fs.readFileSync(
    require.resolve("vscode-oniguruma/release/onig.wasm")
  ).buffer;
  await oniguruma.loadWASM(wasmBin);

  const registry = new vsctm.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
      createOnigString: (s) => new oniguruma.OnigString(s),
    }),
    loadGrammar: async (scopeName) => {
      if (scopeName === "source.mdl") {
        const raw = fs.readFileSync(
          path.join(ROOT, "packages", "vscode-mdl", "syntaxes", "mdl.tmLanguage.json"),
          "utf8"
        );
        return vsctm.parseRawGrammar(raw, "mdl.tmLanguage.json");
      }
      return null;
    },
  });

  const grammar = await registry.loadGrammar("source.mdl");
  if (!grammar) throw new Error("Failed to load source.mdl grammar");

  const ROOT_STATE = grammar.tokenizeLine("", vsctm.INITIAL).ruleStack;

  // ST-33: Verify #lang mdl on line 1 receives meta.lang-line.mdl
  const langLineRes = grammar.tokenizeLine("#lang mdl", vsctm.INITIAL);
  const hasLangScope = langLineRes.tokens.some((t) =>
    t.scopes.includes("meta.lang-line.mdl")
  );
  if (!hasLangScope) {
    throw new Error("Expected #lang mdl on line 1 to have meta.lang-line.mdl scope");
  }

  const files = collectCorpusFiles(ROOT);
  if (files.length === 0) {
    if (process.env.MDL_CI_STRICT === "1") {
      console.error("[grammar-corpus] FAIL (MDL_CI_STRICT=1): no corpus files found");
      process.exit(1);
    }
    console.log("[grammar-corpus] SKIPPED: no corpus files");
    return;
  }

  let balancedCount = 0;
  const unbalancedAtEof = [];

  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const doc = parse(text);
    const parserBalanced = !doc.diagnostics.some((d) => d.severity === "error");

    const t0 = Date.now();
    let ruleStack = vsctm.INITIAL;
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const res = grammar.tokenizeLine(line, ruleStack);
      ruleStack = res.ruleStack;
    }
    const dt = Date.now() - t0;
    if (dt >= 2000) {
      throw new Error(`Grammar performance failure on ${file}: ${dt}ms >= 2000ms`);
    }

    if (parserBalanced) {
      balancedCount += 1;
      if (!ruleStack.equals(ROOT_STATE)) {
        const rel = path.relative(path.join(ROOT, ".cache", "corpora"), file);
        const eofTokens = grammar.tokenizeLine("", ruleStack).tokens;
        const scopes = eofTokens.length > 0 ? eofTokens[0].scopes : [];
        unbalancedAtEof.push({ file: rel, scopes });
      }
    }
  }

  console.log(
    `[grammar-corpus] Tokenized ${files.length} files (${balancedCount} parser-balanced). Unbalanced at EOF: ${unbalancedAtEof.length}`
  );
  if (unbalancedAtEof.length > 0) {
    console.error(unbalancedAtEof.slice(0, 15));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
