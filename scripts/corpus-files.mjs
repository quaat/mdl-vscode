import fs from "node:fs";
import path from "node:path";

export function isBinaryText(buf) {
  if (buf.length === 0) return false;
  let nulCount = 0;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b === 0) {
      nulCount += 1;
      continue;
    }
    if (
      b < 0x20 &&
      b !== 0x09 && // \t
      b !== 0x0a && // \n
      b !== 0x0d && // \r
      b !== 0x0c && // \f
      b !== 0x1b && // ESC
      b !== 0x03    // ^C
    ) {
      return true;
    }
  }
  return nulCount / buf.length > 0.01;
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".cache") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

export function collectCorpusFiles(rootDir) {
  const corporaDir = path.join(rootDir, ".cache", "corpora");
  const candidates = [];

  for (const dirName of ["mdlzork", "mit_zork"]) {
    const base = path.join(corporaDir, dirName);
    for (const file of walk(base)) {
      const lower = file.toLowerCase();
      const rel = path.relative(base, file).replace(/\\/g, "/");
      const isMudOrMdl = lower.endsWith(".mud") || lower.endsWith(".mdl");
      const isItsZork = dirName === "mit_zork" && rel.startsWith("zork/") && /\.[0-9]+$/.test(file);
      if (isMudOrMdl || isItsZork) {
        candidates.push(file);
      }
    }
  }

  for (const dirName of ["mdl_racket", "mdl_websrv"]) {
    const base = path.join(corporaDir, dirName);
    for (const file of walk(base)) {
      const lower = file.toLowerCase();
      if (lower.endsWith(".mdl") || lower.endsWith(".mud")) {
        candidates.push(file);
      }
    }
  }

  const kept = [];
  for (const file of candidates) {
    const buf = fs.readFileSync(file);
    if (!isBinaryText(buf)) {
      kept.push(file);
    }
  }
  kept.sort((a, b) => a.localeCompare(b));
  return kept;
}

export function collectManualCodeBlocks(rootDir) {
  const docsDir = path.join(rootDir, ".cache", "corpora", "mdl_docs", "docs");
  if (!fs.existsSync(docsDir)) return [];
  const blocks = [];
  for (const file of walk(docsDir)) {
    if (!file.endsWith(".md")) continue;
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    let current = [];
    for (const line of lines) {
      if (line.startsWith("    ")) {
        current.push(line.slice(4));
      } else {
        if (current.length > 0) {
          blocks.push({ file: path.basename(file), code: current.join("\n") });
          current = [];
        }
      }
    }
    if (current.length > 0) {
      blocks.push({ file: path.basename(file), code: current.join("\n") });
    }
  }
  return blocks;
}
