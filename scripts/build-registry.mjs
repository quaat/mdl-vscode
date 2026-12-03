import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const FSUBRS = new Set([
  "AND",
  "BIND",
  "COND",
  "DEFMAC",
  "DEFINE",
  "FUNCTION",
  "GDECL",
  "OR",
  "PROG",
  "QUOTE",
  "REPEAT",
  "STACKFORM",
  "UNWIND",
]);

function mapRuntimeStatus(entry) {
  if (!entry) {
    return {
      status: "documented",
      implementationCandidates: [],
      issues: [],
    };
  }
  const cands = entry.implementation_candidates ?? [];
  const issues = (entry.issues ?? []).map((i) => String(i));
  switch (entry.status) {
    case "VERIFIED":
      return { status: "verified", mdlRacketCoverageStatus: entry.status, implementationCandidates: cands, issues };
    case "PARTIAL":
      return { status: "partially-verified", mdlRacketCoverageStatus: entry.status, implementationCandidates: cands, issues };
    case "KNOWN_DEFECT":
    case "ACCEPTED_DEVIATION":
      return { status: "divergent", mdlRacketCoverageStatus: entry.status, implementationCandidates: cands, issues };
    case "UNSUPPORTED":
      return { status: "unsupported", mdlRacketCoverageStatus: entry.status, implementationCandidates: cands, issues };
    case "NOT_TESTED":
      return {
        status: cands.length > 0 ? "implemented-unverified" : "unknown",
        mdlRacketCoverageStatus: entry.status,
        implementationCandidates: cands,
        issues,
      };
    default:
      return { status: "unknown", mdlRacketCoverageStatus: entry.status, implementationCandidates: cands, issues };
  }
}

function parseParams(sigArgsStr) {
  const params = [];
  let minArgs = 0;
  let maxArgs = 0;
  let unbounded = false;
  let ambiguous = false;
  let mode = "required";

  if (sigArgsStr.includes("...") || /\bor\b/i.test(sigArgsStr)) {
    ambiguous = true;
  }

  // Tokenize inside (...), keeping <...>, (...), and "..." as single tokens
  const tokens = sigArgsStr.match(/"[^"]+"|<[^>]+>|\([^)]+\)|[^\s()<>]+/g) ?? [];
  for (const tok of tokens) {
    if (tok === '"OPTIONAL"' || tok === '"OPT"') {
      mode = "optional";
      continue;
    }
    if (tok === '"TUPLE"') {
      mode = "tuple";
      unbounded = true;
      continue;
    }
    if (tok === '"ARGS"') {
      mode = "args";
      unbounded = true;
      continue;
    }
    if (tok === '"AUX"' || tok === '"EXTRA"') {
      mode = "aux";
      continue;
    }
    if (tok.startsWith('"') && tok.endsWith('"')) {
      mode = "other";
      ambiguous = true;
      continue;
    }
    if (mode === "aux") continue;
    params.push({ name: tok, kind: mode, raw: tok });
    if (mode === "required") {
      minArgs += 1;
      maxArgs += 1;
    } else if (mode === "optional") {
      maxArgs += 1;
    }
  }

  return {
    params,
    minArgs,
    maxArgs: unbounded ? null : maxArgs,
    ambiguous,
  };
}

function extractReturnConstraint(declText) {
  const m = declText.match(/\([^)]*\bVALUE\b[^)]*\)\s+([^\n]+)/);
  if (!m) return null;
  return m[1].replace(/\)+$/, "").trim() || null;
}

export function generateRegistry(rootDir = ROOT) {
  const lock = JSON.parse(fs.readFileSync(path.join(rootDir, "sources.lock.json"), "utf8"));
  const docsDir = path.join(rootDir, ".cache", "corpora", "mdl_docs", "docs");
  const app2Path = path.join(docsDir, "appendix-2-predefined-subroutines.md");
  const app3Path = path.join(docsDir, "appendix-3-predefined-types.md");
  const covPath = path.join(rootDir, ".cache", "corpora", "mdl_racket", "docs", "conformance", "coverage.json");
  const manualIndexPath = path.join(rootDir, "packages", "vscode-mdl", "data", "manual-index.json");

  if (!fs.existsSync(app2Path) || !fs.existsSync(app3Path) || !fs.existsSync(covPath)) {
    return null;
  }

  const manualIndex = JSON.parse(fs.readFileSync(manualIndexPath, "utf8"));
  const coverage = JSON.parse(fs.readFileSync(covPath, "utf8"));
  const covMap = new Map();
  for (const e of coverage.entries) {
    covMap.set(e.name, e);
  }

  const curatedPath = path.join(rootDir, "scripts", "registry-curated.json");
  const curated = fs.existsSync(curatedPath)
    ? JSON.parse(fs.readFileSync(curatedPath, "utf8"))
    : {};

  // Parse Appendix 2
  const app2Text = fs.readFileSync(app2Path, "utf8");
  const rawSubroutines = new Map();
  const blockRe = /```\n([\s\S]*?)\n```/g;
  let m;
  while ((m = blockRe.exec(app2Text)) !== null) {
    const block = m[1];
    const lines = block.split(/\r?\n/);
    const declIdx = lines.findIndex((l) => l.trim().startsWith("#DECL"));
    const sigLines = declIdx === -1 ? [lines[0]] : lines.slice(0, declIdx);
    const sigLine = sigLines.map((l) => l.trim()).join(" ").trim();
    const sigMatch = sigLine.match(/^(\S+)\s*(?:\(([\s\S]*)\))?$/);
    if (!sigMatch) continue;
    const name = sigMatch[1];
    const argsStr = sigMatch[2] ?? "";
    const declText = declIdx === -1 ? "" : lines.slice(declIdx).join("\n").trim();
    const lineNum = app2Text.slice(0, m.index).split(/\r?\n/).length;

    const { params, minArgs, maxArgs, ambiguous } = parseParams(argsStr);
    const kind = FSUBRS.has(name) ? "FSUBR" : "SUBR";
    const evalBehavior = kind === "FSUBR" ? "unevaluated-fsubr" : "evaluate-args";
    const returnConstraint = extractReturnConstraint(declText);

    const idxEntry = manualIndex.entries[name];
    const primaryRef = idxEntry?.primary?.[0] ?? idxEntry?.secondary?.[0];
    const manualRef = primaryRef
      ? { section: primaryRef.section, url: primaryRef.url, sourceLine: lineNum }
      : { section: "Appendix 2", url: "appendix-2-predefined-subroutines/", sourceLine: lineNum };

    const runtime = mapRuntimeStatus(covMap.get(name));
    const curatedEntry = Object.prototype.hasOwnProperty.call(curated, name) ? curated[name] : null;
    const arityVerification = ambiguous ? "ambiguous" : curatedEntry ? "verified" : "heuristic";
    const metadataVerification = curatedEntry ? "verified" : ambiguous ? "ambiguous" : "heuristic";
    const summary = curatedEntry
      ? curatedEntry.summary
      : `MDL ${kind} ${name} (${minArgs}${maxArgs === null ? "+" : maxArgs === minArgs ? "" : `..${maxArgs}`} args)${returnConstraint ? ` -> ${returnConstraint}` : ""}.`;
    const examples = curatedEntry ? curatedEntry.examples : [];

    rawSubroutines.set(name, {
      name,
      kind,
      evalBehavior,
      rawSignature: sigLine,
      rawDecl: declText,
      params,
      minArgs,
      maxArgs,
      returnConstraint,
      metadataVerification,
      arityVerification,
      summary,
      examples,
      manualRef,
      runtime,
    });
  }
  const subroutines = Object.fromEntries(
    [...rawSubroutines.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  );

  // Parse Appendix 3
  const app3Lines = fs.readFileSync(app3Path, "utf8").split(/\r?\n/);
  const rawTypes = new Map();
  for (let i = 0; i < app3Lines.length; i++) {
    const line = app3Lines[i];
    if (!line.startsWith("| `")) continue;
    const cols = line.split("|").map((c) => c.trim());
    // cols: ["", "`NAME`", "`TYPEPRIM`", "`S`", "`E`", "`A`", "`flag`", "comments", ""]
    if (cols.length < 7) continue;
    const nameMatch = cols[1].match(/^`([^`]+)`$/);
    if (!nameMatch) continue;
    const name = nameMatch[1];
    const primMatch = cols[2].match(/^`([^`]+)`$/);
    const typeprim = primMatch ? primMatch[1] : name;
    const structured = cols[3].includes("S");
    const evalNonQuote = cols[4].includes("E");
    const applicable = cols[5].includes("A");
    const flagRaw = cols[6].replace(/`/g, "").trim();
    const readerFlag = flagRaw === "X" || flagRaw === "B" || flagRaw === "%" ? flagRaw : null;

    const idxEntry = manualIndex.entries[name];
    const primaryRef = idxEntry?.primary?.[0] ?? idxEntry?.secondary?.[0];
    const manualRef = primaryRef
      ? { section: primaryRef.section, url: primaryRef.url, sourceLine: i + 1 }
      : { section: "Appendix 3", url: "appendix-3-predefined-types/", sourceLine: i + 1 };

    const runtime = mapRuntimeStatus(covMap.get(name));
    const flagsDesc = [
      structured ? "structured" : null,
      evalNonQuote ? "evaluated" : null,
      applicable ? "applicable" : null,
    ]
      .filter(Boolean)
      .join(", ");
    const summary = `MDL predefined TYPE ${name} (PRIMTYPE ${typeprim}${flagsDesc ? `; ${flagsDesc}` : ""}).`;

    rawTypes.set(name, {
      name,
      typeprim,
      structured,
      evalNonQuote,
      applicable,
      readerFlag,
      metadataVerification: "verified",
      summary,
      manualRef,
      runtime,
    });
  }
  const types = Object.fromEntries(
    [...rawTypes.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  );

  return {
    schemaVersion: 2,
    provenance: {
      mdlDocsCommit: lock.sources.mdl_docs.commit,
      mdlRacketCommit: lock.sources.mdl_racket.commit,
      appendix2File: "docs/appendix-2-predefined-subroutines.md",
      appendix3File: "docs/appendix-3-predefined-types.md",
      coverageFile: "docs/conformance/coverage.json",
    },
    manualBaseUrl: manualIndex.baseUrl,
    subroutines,
    types,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const reg = generateRegistry(ROOT);
  if (!reg) {
    if (process.env.MDL_CI_STRICT === "1") {
      console.error("[build-registry] FAIL (MDL_CI_STRICT=1): missing required corpora");
      process.exit(1);
    }
    console.log("[build-registry] SKIPPED: missing required corpora");
    process.exit(0);
  }
  const outPath = path.join(ROOT, "packages", "mdl-registry", "data", "registry.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(reg, null, 2) + "\n", "utf8");
  console.log(
    `[build-registry] Wrote ${Object.keys(reg.subroutines).length} subroutines and ${Object.keys(reg.types).length} types to ${path.relative(ROOT, outPath)}`
  );
}
