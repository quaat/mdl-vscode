import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { parse } = require(path.join(ROOT, "packages", "mdl-syntax", "out", "src", "index.js"));

export function classifyManualBlocks(rootDir = ROOT) {
  const docsDir = path.join(rootDir, ".cache", "corpora", "mdl_docs", "docs");
  if (!fs.existsSync(docsDir)) {
    return null;
  }

  const files = fs
    .readdirSync(docsDir)
    .filter((f) => f.endsWith(".md"))
    .sort();

  const blocks = [];
  const counts = {
    "reader-valid": 0,
    "reader-expected-error": 0,
    transcript: 0,
    "partial-fragment": 0,
    "prose-or-diagram": 0,
  };

  for (const file of files) {
    const lines = fs.readFileSync(path.join(docsDir, file), "utf8").split(/\r?\n/);
    let current = [];
    let startLine = 0;

    const flush = () => {
      if (current.length === 0) return;
      const code = current.join("\n");
      const trimmed = code.trim();
      let category;

      if (!trimmed) {
        category = "prose-or-diagram";
      } else if (/\$|\*ERROR\*|LISTENING-AT-LEVEL/i.test(code)) {
        // Interactive REPL transcripts ($ = ESC) or error listener output
        category = "transcript";
      } else if (
        file.startsWith("appendix-2") ||
        file.startsWith("appendix-4") ||
        file.startsWith("00-")
      ) {
        // Appendix 2 signatures or front matter diagrams
        const doc = parse(code);
        const hasErrors = doc.diagnostics.some((d) => d.severity === "error");
        category = !hasErrors && doc.children.some((c) => c.kind === "Form" || c.kind === "Typed")
          ? "reader-valid"
          : "prose-or-diagram";
      } else {
        const doc = parse(code);
        const hasErrors = doc.diagnostics.some((d) => d.severity === "error");
        if (hasErrors) {
          // Incomplete examples or expected reader errors
          const isUnclosedOrFragment = doc.diagnostics.some(
            (d) => d.code === "MDL-SYN-002" || d.code === "MDL-SYN-001" || d.code === "MDL-SYN-003"
          );
          category = isUnclosedOrFragment ? "partial-fragment" : "reader-expected-error";
        } else if (
          doc.children.length > 0 &&
          doc.children.some(
            (c) =>
              c.kind === "Form" ||
              c.kind === "List" ||
              c.kind === "Vector" ||
              c.kind === "UVector" ||
              c.kind === "Typed" ||
              c.kind === "Quote" ||
              c.kind === "LVal" ||
              c.kind === "GVal" ||
              c.kind === "Segment" ||
              c.kind === "ReadMacro" ||
              c.kind === "String" ||
              c.kind === "Character"
          )
        ) {
          category = "reader-valid";
        } else {
          category = "prose-or-diagram";
        }
      }

      counts[category] += 1;
      blocks.push({
        id: `${file}:${startLine}`,
        file,
        startLine,
        category,
        code,
      });
      current = [];
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith("    ")) {
        if (current.length === 0) startLine = i + 1;
        current.push(line.slice(4));
      } else {
        flush();
      }
    }
    flush();
  }

  return { total: blocks.length, counts, blocks };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = classifyManualBlocks(ROOT);
  if (!res) {
    if (process.env.MDL_CI_STRICT === "1") {
      console.error("[classify-manual-blocks] FAIL: mdl_docs missing in strict mode");
      process.exit(1);
    }
    console.log("[classify-manual-blocks] SKIPPED: mdl_docs missing");
    process.exit(0);
  }
  const outDir = path.join(ROOT, "docs", "evidence", "M1.1");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "manual-blocks-classification.json"),
    JSON.stringify(
      {
        total: res.total,
        counts: res.counts,
        blocks: res.blocks.map(({ id, file, startLine, category }) => ({
          id,
          file,
          startLine,
          category,
        })),
      },
      null,
      2
    ) + "\n",
    "utf8"
  );
  console.log("[classify-manual-blocks]", JSON.stringify(res.counts));
}
