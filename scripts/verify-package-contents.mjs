import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, "..");

export function listZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  // Find End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error(`Invalid ZIP/VSIX archive (missing EOCD): ${zipPath}`);
  }
  const cdCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let cursor = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`Corrupt ZIP central directory at ${cursor} in ${zipPath}`);
    }
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    entries.push(name);
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries.sort();
}

export function listTgzEntries(tgzPath) {
  const gz = fs.readFileSync(tgzPath);
  const tar = zlib.gunzipSync(gz);
  const entries = [];
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const rawName = header.subarray(0, 100);
    const nulIdx = rawName.indexOf(0);
    const name = rawName.subarray(0, nulIdx >= 0 ? nulIdx : 100).toString("utf8");
    const sizeStr = header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim();
    const size = parseInt(sizeStr || "0", 8);
    const prefixRaw = header.subarray(345, 500);
    const pNul = prefixRaw.indexOf(0);
    const prefix = prefixRaw.subarray(0, pNul >= 0 ? pNul : 155).toString("utf8");
    const fullName = prefix ? `${prefix}/${name}` : name;
    entries.push(fullName);
    const blocks = Math.ceil(size / 512);
    offset += 512 + blocks * 512;
  }
  return entries.sort();
}

function checkAllowlist(label, entries, required, allowedPatterns) {
  for (const req of required) {
    if (!entries.includes(req)) {
      throw new Error(`[${label}] Missing required entry: ${req}`);
    }
  }
  for (const entry of entries) {
    if (entry.includes(".cache/") || entry.includes("..")) {
      throw new Error(`[${label}] Forbidden path in archive: ${entry}`);
    }
    if (!allowedPatterns.some((re) => re.test(entry))) {
      throw new Error(`[${label}] Unexpected archive entry not in allowlist: ${entry}`);
    }
  }
}

export function verifyPackageContents({ rootDir = DEFAULT_ROOT, version } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const ver = version ?? pkg.version;
  const distDir = path.join(rootDir, "dist");

  const vsixPath = path.join(distDir, `mdl-language-${ver}.vsix`);
  const lintTgz = path.join(distDir, `mdl-tools-lint-${ver}.tgz`);
  const lspTgz = path.join(distDir, `mdl-tools-language-server-${ver}.tgz`);
  const fmtTgz = path.join(distDir, `mdl-tools-formatter-${ver}.tgz`);
  const testTgz = path.join(distDir, `mdl-tools-test-${ver}.tgz`);
  const replTgz = path.join(distDir, `mdl-tools-repl-${ver}.tgz`);
  const emacsTgz = path.join(distDir, `mdl-emacs-${ver}.tar.gz`);

  for (const f of [vsixPath, lintTgz, lspTgz, fmtTgz, testTgz, replTgz, emacsTgz]) {
    if (!fs.existsSync(f)) {
      throw new Error(`Missing release artifact: ${f}`);
    }
  }

  const vsixEntries = listZipEntries(vsixPath);
  checkAllowlist(
    "VSIX",
    vsixEntries,
    [
      "extension/package.json",
      "extension/dist/extension.js",
      "extension/dist/server.js",
      "extension/dist/debugAdapter.js",
      "extension/syntaxes/mdl.tmLanguage.json",
      "extension/language-configuration.json",
      "extension/snippets/mdl.code-snippets",
      "extension/schemas/mdl.project.schema.json",
      "extension/data/manual-index.json",
      "extension/LICENSE.txt",
    ],
    [
      /^\[Content_Types\]\.xml$/,
      /^extension\.vsixmanifest$/,
      /^extension\/package\.json$/,
      /^extension\/readme\.md$/i,
      /^extension\/changelog\.md$/i,
      /^extension\/LICENSE\.txt$/,
      /^extension\/language-configuration\.json$/,
      /^extension\/dist\/extension\.js$/,
      /^extension\/dist\/server\.js$/,
      /^extension\/dist\/debugAdapter\.js$/,
      /^extension\/syntaxes\/mdl\.tmLanguage\.json$/,
      /^extension\/snippets\/mdl\.code-snippets$/,
      /^extension\/schemas\/mdl\.project\.schema\.json$/,
      /^extension\/data\/manual-index\.json$/,
    ]
  );

  const lintEntries = listTgzEntries(lintTgz);
  checkAllowlist(
    "mdl-tools-lint",
    lintEntries,
    ["package/package.json", "package/dist/cli.js"],
    [
      /^package\/package\.json$/,
      /^package\/dist\/cli\.js$/,
      /^package\/README\.md$/,
      /^package\/LICENSE$/,
    ]
  );

  const lspEntries = listTgzEntries(lspTgz);
  checkAllowlist(
    "mdl-tools-language-server",
    lspEntries,
    ["package/package.json", "package/dist/server.js"],
    [
      /^package\/package\.json$/,
      /^package\/dist\/server\.js$/,
      /^package\/README\.md$/,
      /^package\/LICENSE$/,
    ]
  );

  const fmtEntries = listTgzEntries(fmtTgz);
  checkAllowlist(
    "mdl-tools-formatter",
    fmtEntries,
    ["package/package.json", "package/dist/cli.js", "package/dist/index.js"],
    [
      /^package\/package\.json$/,
      /^package\/dist\/cli\.js$/,
      /^package\/dist\/index\.js$/,
      /^package\/README\.md$/,
      /^package\/LICENSE$/,
    ]
  );

  const testEntries = listTgzEntries(testTgz);
  checkAllowlist(
    "mdl-tools-test",
    testEntries,
    ["package/package.json", "package/dist/cli.js"],
    [
      /^package\/package\.json$/,
      /^package\/dist\/cli\.js$/,
      /^package\/README\.md$/,
      /^package\/LICENSE$/,
    ]
  );

  const replEntries = listTgzEntries(replTgz);
  checkAllowlist(
    "mdl-tools-repl",
    replEntries,
    ["package/package.json", "package/dist/mdl-repl.js"],
    [
      /^package\/package\.json$/,
      /^package\/dist\/mdl-repl\.js$/,
      /^package\/README\.md$/,
      /^package\/LICENSE$/,
    ]
  );

  const emacsEntries = listTgzEntries(emacsTgz);
  const emacsPrefix = `mdl-emacs-${ver}/`;
  checkAllowlist(
    "mdl-emacs",
    emacsEntries,
    [
      `${emacsPrefix}mdl-mode.el`,
      `${emacsPrefix}inferior-mdl-mode.el`,
      `${emacsPrefix}Makefile`,
      `${emacsPrefix}README.md`,
      `${emacsPrefix}LICENSE`,
      `${emacsPrefix}tests/mdl-mode-test.el`,
      `${emacsPrefix}tests/inferior-mdl-mode-test.el`,
      `${emacsPrefix}tests/mdl-eglot-test.el`,
    ],
    [
      new RegExp(`^mdl-emacs-${ver.replace(/\./g, "\\.")}/(?:LICENSE|Makefile|README\\.md|mdl-mode\\.el|inferior-mdl-mode\\.el|tests/[A-Za-z0-9_.-]+\\.el)$`),
    ]
  );

  return { vsixEntries, lintEntries, lspEntries, fmtEntries, testEntries, replEntries, emacsEntries };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let rootDir = DEFAULT_ROOT;
  let version;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--root" && i + 1 < args.length) rootDir = path.resolve(args[++i]);
    else if (args[i] === "--version" && i + 1 < args.length) version = args[++i];
  }
  const res = verifyPackageContents({ rootDir, version });
  console.log(
    `[verify-package-contents] PASS: VSIX (${res.vsixEntries.length} entries), lint (${res.lintEntries.length}), lsp (${res.lspEntries.length}), fmt (${res.fmtEntries.length}), test (${res.testEntries.length}), repl (${res.replEntries.length}), emacs (${res.emacsEntries.length})`
  );
}
