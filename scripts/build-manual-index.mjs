import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "sources.lock.json"), "utf8"));
const docsCommit = lock.sources.mdl_docs.commit;
const docsDir = path.join(ROOT, ".cache", "corpora", "mdl_docs", "docs");
const indexMdPath = path.join(docsDir, "appendix-8-name-index.md");
const outPath = path.join(ROOT, "packages", "vscode-mdl", "data", "manual-index.json");

if (!fs.existsSync(indexMdPath)) {
  console.log("[build-manual-index] SKIPPED: mdl_docs corpus not fetched");
  process.exit(0);
}

function toReadTheDocsRelUrl(mdTarget) {
  const [filePart, anchor] = mdTarget.split("#");
  const slug = filePart.replace(/\.md$/, "");
  const base = slug === "index" ? "" : `${slug}/`;
  return anchor ? `${base}#${anchor}` : base;
}

const lines = fs.readFileSync(indexMdPath, "utf8").split(/\r?\n/);
const entries = {};
let currentName = null;

for (const line of lines) {
  if (!line.startsWith("|")) continue;
  const parts = line.split("|").map((s) => s.trim());
  if (parts.length < 3) continue;
  const nameCell = parts[1];
  const refsCell = parts[2];
  if (!refsCell || refsCell === "---" || nameCell === "---") continue;

  if (nameCell.length > 0) {
    // Strip surrounding backticks if present
    const m = nameCell.match(/^`(.+)`$/);
    currentName = m ? m[1] : nameCell;
  }
  if (!currentName) continue;

  if (!entries[currentName]) {
    entries[currentName] = { primary: [], secondary: [] };
  }

  // Match **[sec](target)** or [sec](target)
  const linkRe = /(\*\*)?\[([^\]]+)\]\(([^)]+)\)\1?/g;
  let match;
  while ((match = linkRe.exec(refsCell)) !== null) {
    const isPrimary = Boolean(match[1]);
    const section = match[2];
    const target = match[3];
    const url = toReadTheDocsRelUrl(target);
    const list = isPrimary ? entries[currentName].primary : entries[currentName].secondary;
    list.push({ section, url });
  }
}

const output = {
  source: {
    repo: lock.sources.mdl_docs.url,
    commit: docsCommit,
    file: "docs/appendix-8-name-index.md",
  },
  baseUrl: "https://mdl-language.readthedocs.io/en/latest/",
  entries,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + "\n", "utf8");
console.log(`[build-manual-index] Wrote ${Object.keys(entries).length} entries to ${path.relative(ROOT, outPath)}`);
