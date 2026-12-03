import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const spec = require(path.join(ROOT, "packages", "mdl-syntax", "out", "src", "spec.js"));

const srcPath = path.join(ROOT, "packages", "vscode-mdl", "syntaxes", "mdl.tmLanguage.src.json");
const outPath = path.join(ROOT, "packages", "vscode-mdl", "syntaxes", "mdl.tmLanguage.json");

function stripAnchors(reStr) {
  return reStr.replace(/^\^/, "").replace(/\$$/, "");
}

const delimClass = spec.DELIMITER_CLASS_INNER;
const delimAhead = `(?=$|[${delimClass}]|!\\]|!>)`;
const tokenStart = `(?<=^|[${delimClass}]|!\\[|!\\]|!>|['.,!%])`;
const atomChar = `(?:\\\\.|[^${delimClass}\\\\]|!(?![\\]>]))`;
const atomRun = `${atomChar}+`;
const atomFirst = `(?:\\\\.|[^${delimClass}\\\\!.,'%#;]|!(?![\\]>"\\\\]))`;
const prefixChain = `(?:%%|['.,%]|!(?=[.,<])|#${atomChar}*[ \\t]*)*`;

const replacements = {
  "{{DELIM_CLASS}}": delimClass,
  "{{DELIM_AHEAD}}": delimAhead,
  "{{TOKEN_START}}": tokenStart,
  "{{ATOM_CHAR}}": atomChar,
  "{{ATOM_RUN}}": atomRun,
  "{{ATOM_FIRST}}": atomFirst,
  "{{PREFIX_CHAIN}}": prefixChain,
  "{{NUM_FIX}}": stripAnchors(spec.NUMBER_PATTERN_SOURCES.fix),
  "{{NUM_FIX_DEC}}": stripAnchors(spec.NUMBER_PATTERN_SOURCES.fixDecimal),
  "{{NUM_OCTAL}}": stripAnchors(spec.NUMBER_PATTERN_SOURCES.octal),
  "{{NUM_FLOAT_DEC}}": stripAnchors(spec.NUMBER_PATTERN_SOURCES.floatDecimal),
  "{{NUM_FLOAT_DOT}}": stripAnchors(spec.NUMBER_PATTERN_SOURCES.floatLeadingDot),
  "{{NUM_FLOAT_DOT_EXP}}": stripAnchors(spec.NUMBER_PATTERN_SOURCES.floatLeadingDotExp),
  "{{NUM_FLOAT_EXP}}": stripAnchors(spec.NUMBER_PATTERN_SOURCES.floatExp),
};

export function generateGrammarText() {
  let raw = fs.readFileSync(srcPath, "utf8");
  for (const [key, val] of Object.entries(replacements)) {
    const jsonEscaped = val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    raw = raw.split(key).join(jsonEscaped);
  }
  const parsed = JSON.parse(raw);
  return JSON.stringify(parsed, null, 2) + "\n";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outText = generateGrammarText();
  fs.writeFileSync(outPath, outText, "utf8");
  console.log(`[build-grammar] Wrote ${path.relative(ROOT, outPath)}`);
}
