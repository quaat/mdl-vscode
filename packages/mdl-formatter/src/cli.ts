import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  DEFAULT_MAX_FILE_SIZE,
  HARD_MAX_FILE_SIZE,
} from "@mdl-tools/syntax";
import {
  canonicalizeRootPath,
  checkPathWithinRoot,
  compileGlob,
  HARD_MAX_CONFIG_BYTES,
  MdlProjectConfig,
  readBoundedRegularFile,
  validateProjectConfig,
} from "@mdl-tools/workspace";
import {
  DEFAULT_FORMATTER_CONFIG,
  FormatterConfig,
  formatDocument,
  validateFormatterConfig,
} from "./index";

declare const __MDL_FMT_VERSION__: string | undefined;

const DEFAULT_MAX_FILES = 5_000;
const HARD_MAX_FILES = 20_000;
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const HARD_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_TRAVERSAL_DEPTH = 64;

function getPackageVersion(): string {
  if (typeof __MDL_FMT_VERSION__ === "string") {
    return __MDL_FMT_VERSION__;
  }
  try {
    const pkgPath = path.resolve(__dirname, "..", "..", "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    if (pkg.version) return pkg.version;
  } catch {
    // Fallback if package.json cannot be read
  }
  return "0.0.0";
}

function hasSymlinkParent(target: string): boolean {
  const resolved = path.resolve(target);
  const parentDir = path.dirname(resolved);
  try {
    if (fs.lstatSync(resolved).isSymbolicLink() || fs.lstatSync(parentDir).isSymbolicLink()) {
      return true;
    }
  } catch {
    return true;
  }
  if (!path.isAbsolute(target)) {
    const relParts =
      process.platform === "win32"
        ? target.replace(/\\/g, "/").split("/")
        : target.split("/");
    let cur = process.cwd();
    for (let i = 0; i < relParts.length - 1; i++) {
      if (!relParts[i] || relParts[i] === ".") continue;
      cur = path.resolve(cur, relParts[i]);
      try {
        if (fs.lstatSync(cur).isSymbolicLink()) return true;
      } catch {
        return true;
      }
    }
  } else {
    let cur = parentDir;
    while (true) {
      if (process.platform === "darwin" && (cur === "/var" || cur === "/tmp" || cur === "/etc")) {
        break;
      }
      try {
        if (fs.lstatSync(cur).isSymbolicLink()) return true;
      } catch {
        return true;
      }
      const next = path.dirname(cur);
      if (next === cur) break;
      cur = next;
    }
  }
  return false;
}

function collectFiles(
  targets: string[],
  includeGlobs: string[],
  excludeGlobs: string[],
  maxFiles: number,
  projectDir?: string,
  matchSuffix = true
): { files: string[]; errors: string[]; skippedSymlinks: number; capHit: boolean } {
  const includeMatchers = includeGlobs.map((g) => compileGlob(g, { matchSuffix }));
  const excludeMatchers = excludeGlobs.map((g) => compileGlob(g, { matchSuffix }));
  const files = new Set<string>();
  const errors: string[] = [];
  let skippedSymlinks = 0;
  let capHit = false;
  let visitedEntries = 0;
  const maxEntries = maxFiles * 10;

  const toFilterPath = (absPath: string, fallbackRel: string): string => {
    if (projectDir) {
      const rel = path.relative(projectDir, absPath).replace(/\\/g, "/");
      if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
        return rel;
      }
    }
    return fallbackRel.replace(/\\/g, "/");
  };

  const matchesFilters = (relPath: string, isExplicitFile: boolean): boolean => {
    const norm = relPath.replace(/\\/g, "/");
    if (excludeMatchers.some((m) => m(norm))) return false;
    if (includeMatchers.length > 0) return includeMatchers.some((m) => m(norm));
    if (isExplicitFile) return true;
    const lower = norm.toLowerCase();
    return lower.endsWith(".mdl") || lower.endsWith(".mud");
  };

  for (const target of targets) {
    if (files.size >= maxFiles) {
      capHit = true;
      break;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(target);
    } catch {
      errors.push(`Path not found: ${target}`);
      continue;
    }
    if (st.isSymbolicLink()) {
      skippedSymlinks += 1;
      continue;
    }
    if (st.isFile()) {
      if (hasSymlinkParent(target)) {
        skippedSymlinks += 1;
        continue;
      }
      const canonicalFile = canonicalizeRootPath(path.dirname(target));
      const absFile = canonicalFile ? path.join(canonicalFile, path.basename(target)) : path.resolve(target);
      if (matchesFilters(toFilterPath(absFile, target), true)) {
        files.add(absFile);
      }
      continue;
    }
    if (st.isDirectory()) {
      if (hasSymlinkParent(target)) {
        skippedSymlinks += 1;
        continue;
      }
      const canonicalDirRoot = canonicalizeRootPath(target);
      if (!canonicalDirRoot) {
        errors.push(`Directory could not be canonicalized: ${target}`);
        continue;
      }
      const visitedDirs = new Set<string>();
      const walk = (dir: string, relBase: string, depth: number): void => {
        if (depth > MAX_TRAVERSAL_DEPTH) {
          errors.push(`Maximum directory depth (${MAX_TRAVERSAL_DEPTH}) exceeded at ${dir}`);
          return;
        }
        if (files.size >= maxFiles) {
          capHit = true;
          return;
        }
        const checkedDir = checkPathWithinRoot(canonicalDirRoot, dir);
        if (!checkedDir.ok) {
          if (checkedDir.reason === "symlink" || checkedDir.reason === "escape") {
            skippedSymlinks += 1;
          }
          return;
        }
        if (visitedDirs.has(checkedDir.canonicalPath)) return;
        visitedDirs.add(checkedDir.canonicalPath);

        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(checkedDir.canonicalPath, { withFileTypes: true });
        } catch {
          errors.push(`Unreadable directory: ${dir}`);
          return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          visitedEntries += 1;
          if (files.size >= maxFiles || visitedEntries > maxEntries) {
            capHit = true;
            return;
          }
          const full = path.join(checkedDir.canonicalPath, entry.name);
          const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
          const filterRel = toFilterPath(full, rel);
          if (entry.isSymbolicLink()) {
            skippedSymlinks += 1;
            continue;
          }
          if (entry.isDirectory()) {
            if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".cache") {
              continue;
            }
            if (excludeMatchers.some((m) => m(filterRel))) continue;
            walk(full, rel, depth + 1);
          } else if (entry.isFile() && matchesFilters(filterRel, false)) {
            const checkedFile = checkPathWithinRoot(canonicalDirRoot, full);
            if (!checkedFile.ok) {
              if (checkedFile.reason === "symlink" || checkedFile.reason === "escape") {
                skippedSymlinks += 1;
              }
              continue;
            }
            files.add(checkedFile.canonicalPath);
          }
        }
      };
      walk(canonicalDirRoot, "", 0);
      continue;
    }
    errors.push(`Unsupported file type: ${target}`);
  }

  return {
    files: [...files].sort((a, b) => a.localeCompare(b)),
    errors,
    skippedSymlinks,
    capHit,
  };
}

function findNearestProjectConfig(startDir: string): string | undefined {
  if (hasSymlinkParent(startDir)) return undefined;
  let cur = path.resolve(startDir);
  while (true) {
    const candidate = path.join(cur, "mdl.project.json");
    try {
      const st = fs.lstatSync(candidate);
      if (st.isFile() && !st.isSymbolicLink() && !hasSymlinkParent(candidate)) {
        return candidate;
      }
    } catch {
      // Not present at this level
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return undefined;
}

function loadProjectConfigFile(configPath: string): {
  ok: true;
  config: MdlProjectConfig;
  projectDir: string;
} | {
  ok: false;
  error: string;
} {
  if (hasSymlinkParent(configPath)) {
    return { ok: false, error: `Refusing symlinked project config path: ${configPath}` };
  }
  const projectDir = path.dirname(path.resolve(configPath));
  const canonicalRoot = canonicalizeRootPath(projectDir);
  if (!canonicalRoot) {
    return { ok: false, error: `Cannot canonicalize project directory for ${configPath}` };
  }
  const readRes = readBoundedRegularFile(configPath, HARD_MAX_CONFIG_BYTES);
  if (!readRes.ok) {
    return { ok: false, error: `Cannot read project config ${configPath}: ${readRes.reason}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readRes.text);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON in ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const validated = validateProjectConfig(parsed);
  if (!validated.valid || !validated.config) {
    return {
      ok: false,
      error: `Invalid project config in ${configPath}: ${validated.errors.join("; ")}`,
    };
  }
  return { ok: true, config: validated.config, projectDir: canonicalRoot };
}

interface FileIdentity {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  mode: number;
}

function readFileBoundedNoFollow(
  filePath: string,
  maxBytes: number
):
  | { ok: true; buf: Buffer; identity: FileIdentity }
  | { ok: false; code: "symlink" | "too-large" | "io-error"; error: string } {
  if (hasSymlinkParent(filePath)) {
    return { ok: false, code: "symlink", error: `Skipping symlink path: ${filePath}` };
  }
  const noFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
  const nonBlock = typeof fs.constants.O_NONBLOCK === "number" ? fs.constants.O_NONBLOCK : 0;
  let fd: number;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollow | nonBlock);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ELOOP") {
      return { ok: false, code: "symlink", error: `Skipping symlink: ${filePath}` };
    }
    return {
      ok: false,
      code: "io-error",
      error: `Cannot open ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      return { ok: false, code: "io-error", error: `Not a regular file: ${filePath}` };
    }
    if (st.size > maxBytes) {
      return { ok: false, code: "too-large", error: `Skipping oversized file (${st.size} bytes): ${filePath}` };
    }
    const buf = Buffer.allocUnsafe(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = fs.readSync(fd, buf, offset, st.size - offset, null);
      if (n === 0) break;
      offset += n;
    }
    const extra = Buffer.allocUnsafe(1);
    if (fs.readSync(fd, extra, 0, 1, null) > 0) {
      return { ok: false, code: "io-error", error: `File grew during read: ${filePath}` };
    }
    return {
      ok: true,
      buf: offset === st.size ? buf : buf.subarray(0, offset),
      identity: {
        dev: st.dev,
        ino: st.ino,
        size: st.size,
        mtimeMs: st.mtimeMs,
        mode: st.mode & 0o777,
      },
    };
  } finally {
    fs.closeSync(fd);
  }
}

function writeFileAtomic(targetPath: string, content: string, expected: FileIdentity): void {
  if (hasSymlinkParent(targetPath)) {
    throw new Error(`Refusing atomic write through symlink path: ${targetPath}`);
  }
  const dir = path.dirname(targetPath);
  const rand = crypto.randomBytes(6).toString("hex");
  const tmpPath = path.join(dir, `.mdl-fmt.${process.pid}.${rand}.tmp`);
  try {
    const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, expected.mode);
    try {
      fs.writeFileSync(fd, content, "utf8");
      fs.fchmodSync(fd, expected.mode);
    } finally {
      fs.closeSync(fd);
    }
    const cur = fs.lstatSync(targetPath);
    if (cur.isSymbolicLink() || !cur.isFile()) {
      throw new Error(`Target is no longer a regular file: ${targetPath}`);
    }
    if (
      cur.dev !== expected.dev ||
      cur.ino !== expected.ino ||
      cur.size !== expected.size ||
      cur.mtimeMs !== expected.mtimeMs
    ) {
      throw new Error(`Concurrent modification detected before write: ${targetPath}`);
    }
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort cleanup
    }
    throw err;
  }
}

export function formatUnifiedDiff(filePath: string, before: string, after: string): string {
  const oldLines = before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);
  const lines: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`];
  const maxLen = Math.max(oldLines.length, newLines.length);
  let i = 0;
  while (i < maxLen) {
    if (oldLines[i] === newLines[i]) {
      i += 1;
      continue;
    }
    const start = Math.max(0, i - 2);
    let end = i;
    while (end < maxLen && (oldLines[end] !== newLines[end] || (end + 1 < maxLen && oldLines[end + 1] !== newLines[end + 1]))) {
      end += 1;
    }
    const ctxEnd = Math.min(maxLen, end + 2);
    const oldStart = Math.min(start + 1, oldLines.length);
    const newStart = Math.min(start + 1, newLines.length);
    const oldCount = Math.max(0, Math.min(ctxEnd, oldLines.length) - start);
    const newCount = Math.max(0, Math.min(ctxEnd, newLines.length) - start);
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (let k = start; k < ctxEnd; k++) {
      const o = oldLines[k];
      const n = newLines[k];
      if (o === n) {
        if (o !== undefined) lines.push(` ${o}`);
      } else {
        if (o !== undefined) lines.push(`-${o}`);
        if (n !== undefined) lines.push(`+${n}`);
      }
    }
    i = ctxEnd;
  }
  return lines.join("\n") + "\n";
}

function decodeUtf8Strict(buf: Buffer): { ok: true; text: string } | { ok: false; error: string } {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    return { ok: true, text: decoder.decode(buf) };
  } catch {
    return { ok: false, error: "File is not valid UTF-8" };
  }
}

function usage(): string {
  return [
    "mdl-fmt — Conservative, non-evaluating formatter for historical MDL and MDL-Racket",
    "",
    "Usage:",
    "  mdl-fmt [options] <file-or-dir>...",
    "  mdl-fmt --stdin [options]",
    "",
    "Modes (default: --check):",
    "  --check               Check formatting without modifying files (exit 1 if changes needed)",
    "  --write               Atomically rewrite files that need formatting",
    "  --diff                Print unified diff for files that would change",
    "  --stdin               Read source from stdin and write formatted output to stdout",
    "",
    "Options:",
    "  --indent-size <n>     Spaces per indentation level (1..8, default 2)",
    "  --use-tabs            Indent with tabs instead of spaces",
    "  --no-tabs             Indent with spaces (default)",
    `  --max-file-size <n>   Maximum file size in bytes (1024..${HARD_MAX_FILE_SIZE}, default ${DEFAULT_MAX_FILE_SIZE})`,
    "  --project <path>      Explicit mdl.project.json path",
    "  --no-project          Disable mdl.project.json auto-discovery",
    "  --strict              Treat abstained or unreadable files as exit 1",
    "  -q, --quiet           Suppress non-error status output",
    "  -V, --version         Print version and exit",
    "  -h, --help            Print this help and exit",
    "",
    "Exit codes:",
    "  0  All files clean / formatted successfully",
    "  1  Formatting needed (--check) or abstained under --strict",
    "  2  Invalid CLI usage or configuration",
    "  3  I/O or internal error",
  ].join("\n");
}

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  readStdin: (maxBytes: number) => Promise<Buffer>;
}

const defaultIo: CliIo = {
  stdout: (t) => process.stdout.write(t),
  stderr: (t) => process.stderr.write(t),
  readStdin: (maxBytes) =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      let exceeded = false;
      process.stdin.on("data", (chunk: Buffer) => {
        if (exceeded) return;
        total += chunk.length;
        if (total > maxBytes) {
          exceeded = true;
          reject(new Error(`Stdin exceeds max-file-size (${maxBytes} bytes)`));
          return;
        }
        chunks.push(chunk);
      });
      process.stdin.on("end", () => {
        if (!exceeded) resolve(Buffer.concat(chunks));
      });
      process.stdin.on("error", (err) => {
        if (!exceeded) reject(err);
      });
    }),
};

export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  let modeCheck = false;
  let modeWrite = false;
  let modeDiff = false;
  let useStdin = false;
  let strict = false;
  let quiet = false;
  let projectPath: string | undefined;
  let noProject = false;
  let indentSizeOverride: number | undefined;
  let useTabsOverride: boolean | undefined;
  let maxFileSize = DEFAULT_MAX_FILE_SIZE;
  const targets: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      io.stdout(usage() + "\n");
      return 0;
    }
    if (arg === "-V" || arg === "--version") {
      io.stdout(getPackageVersion() + "\n");
      return 0;
    }
    if (arg === "--check") {
      modeCheck = true;
      continue;
    }
    if (arg === "--write") {
      modeWrite = true;
      continue;
    }
    if (arg === "--diff") {
      modeDiff = true;
      continue;
    }
    if (arg === "--stdin") {
      useStdin = true;
      continue;
    }
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    if (arg === "-q" || arg === "--quiet") {
      quiet = true;
      continue;
    }
    if (arg === "--use-tabs") {
      useTabsOverride = true;
      continue;
    }
    if (arg === "--no-tabs") {
      useTabsOverride = false;
      continue;
    }
    if (arg === "--no-project") {
      noProject = true;
      continue;
    }
    if (arg === "--project") {
      const next = argv[++i];
      if (!next) {
        io.stderr("Missing value for --project\n");
        return 2;
      }
      projectPath = next;
      continue;
    }
    if (arg === "--indent-size") {
      const next = argv[++i];
      if (!next || !/^\d+$/.test(next)) {
        io.stderr("Invalid value for --indent-size\n");
        return 2;
      }
      indentSizeOverride = Number(next);
      if (indentSizeOverride < 1 || indentSizeOverride > 8) {
        io.stderr("--indent-size must be between 1 and 8\n");
        return 2;
      }
      continue;
    }
    if (arg === "--max-file-size") {
      const next = argv[++i];
      if (!next || !/^\d+$/.test(next)) {
        io.stderr("Invalid value for --max-file-size\n");
        return 2;
      }
      maxFileSize = Number(next);
      if (maxFileSize < 1024 || maxFileSize > HARD_MAX_FILE_SIZE) {
        io.stderr(`--max-file-size must be between 1024 and ${HARD_MAX_FILE_SIZE}\n`);
        return 2;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      io.stderr(`Unknown option: ${arg}\n`);
      return 2;
    }
    targets.push(arg);
  }

  if (modeWrite && (modeCheck || modeDiff || useStdin)) {
    io.stderr("--write cannot be combined with --check, --diff, or --stdin\n");
    return 2;
  }

  if (!modeWrite && !modeDiff && !useStdin) {
    modeCheck = true;
  }

  let projectConfig: MdlProjectConfig | undefined;
  let projectDir: string | undefined;
  if (!noProject) {
    const resolvedConfigPath = projectPath ?? findNearestProjectConfig(process.cwd());
    if (resolvedConfigPath) {
      const loaded = loadProjectConfigFile(resolvedConfigPath);
      if (!loaded.ok) {
        io.stderr(loaded.error + "\n");
        return 2;
      }
      projectConfig = loaded.config;
      projectDir = loaded.projectDir;
    } else if (projectPath) {
      io.stderr(`Project config not found: ${projectPath}\n`);
      return 2;
    }
  }

  const effectiveMaxFileSize = Math.min(
    maxFileSize,
    projectConfig?.limits.maxFileSize ?? HARD_MAX_FILE_SIZE
  );
  const effectiveMaxFiles = Math.min(
    projectConfig?.limits.maxFiles ?? DEFAULT_MAX_FILES,
    HARD_MAX_FILES
  );
  const effectiveMaxTotalBytes = Math.min(
    projectConfig?.limits.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
    HARD_MAX_TOTAL_BYTES
  );

  const fmtRaw: Partial<FormatterConfig> = {
    ...DEFAULT_FORMATTER_CONFIG,
    ...(projectConfig?.profile ? { profile: projectConfig.profile } : {}),
    maxFileSize: effectiveMaxFileSize,
  };
  if (projectConfig && "format" in projectConfig) {
    const projFmt = (projectConfig as MdlProjectConfig & { format?: Partial<FormatterConfig> }).format;
    if (projFmt?.indentSize !== undefined) fmtRaw.indentSize = projFmt.indentSize;
    if (projFmt?.useTabs !== undefined) fmtRaw.useTabs = projFmt.useTabs;
  }
  if (indentSizeOverride !== undefined) fmtRaw.indentSize = indentSizeOverride;
  if (useTabsOverride !== undefined) fmtRaw.useTabs = useTabsOverride;

  const validatedCfg = validateFormatterConfig(fmtRaw);
  if (!validatedCfg.valid) {
    io.stderr(`Invalid formatter configuration: ${validatedCfg.errors.join("; ")}\n`);
    return 2;
  }
  const fmtConfig = validatedCfg.config;

  if (useStdin) {
    let rawBuf: Buffer;
    try {
      rawBuf = await io.readStdin(maxFileSize);
    } catch (err) {
      io.stderr(`${err instanceof Error ? err.message : String(err)}\n`);
      return 3;
    }
    const decoded = decodeUtf8Strict(rawBuf);
    if (!decoded.ok) {
      io.stderr(`stdin: ${decoded.error}\n`);
      return 3;
    }
    const res = formatDocument(decoded.text, fmtConfig);
    if (res.status === "abstained" || res.status === "validation-failed") {
      if (!quiet) {
        io.stderr(`stdin: abstained (${res.code ?? res.status}): ${res.reason ?? ""}\n`);
      }
      if (strict) return 1;
    }
    if (modeDiff) {
      if (res.changed) {
        io.stdout(formatUnifiedDiff("stdin", decoded.text, res.text));
      }
      return modeCheck && res.changed ? 1 : 0;
    }
    if (modeCheck) {
      return res.changed ? 1 : 0;
    }
    io.stdout(res.text);
    return 0;
  }

  if (targets.length === 0) {
    io.stderr("No input files or directories specified. Pass --help for usage.\n");
    return 2;
  }

  const includeGlobs = projectConfig?.include ?? [];
  const excludeGlobs = projectConfig?.exclude ?? [];
  const collected = collectFiles(targets, includeGlobs, excludeGlobs, effectiveMaxFiles, projectDir);
  for (const err of collected.errors) {
    io.stderr(err + "\n");
  }
  if (collected.capHit) {
    io.stderr(`Warning: file limit (${effectiveMaxFiles}) reached\n`);
  }
  if (collected.files.length === 0) {
    if (collected.errors.length > 0) return 3;
    io.stderr("No matching MDL files found.\n");
    return 2;
  }

  let totalBytes = 0;
  let needsFormatCount = 0;
  let abstainedCount = 0;
  let writtenCount = 0;
  let ioErrorCount = collected.errors.length > 0 ? 1 : 0;

  for (const filePath of collected.files) {
    const readRes = readFileBoundedNoFollow(filePath, effectiveMaxFileSize);
    if (!readRes.ok) {
      if (readRes.code === "symlink") {
        collected.skippedSymlinks += 1;
        if (!quiet) io.stderr(`${readRes.error}\n`);
      } else if (readRes.code === "too-large") {
        abstainedCount += 1;
        if (!quiet) io.stderr(`${readRes.error}\n`);
      } else {
        io.stderr(`${readRes.error}\n`);
        ioErrorCount += 1;
      }
      continue;
    }
    totalBytes += readRes.identity.size;
    if (totalBytes > effectiveMaxTotalBytes) {
      io.stderr("Total byte budget exceeded\n");
      ioErrorCount += 1;
      break;
    }

    const decoded = decodeUtf8Strict(readRes.buf);
    if (!decoded.ok) {
      io.stderr(`${filePath}: ${decoded.error}\n`);
      ioErrorCount += 1;
      continue;
    }

    const res = formatDocument(decoded.text, fmtConfig);
    if (res.status === "abstained" || res.status === "validation-failed") {
      abstainedCount += 1;
      if (!quiet) {
        io.stderr(`${filePath}: abstained (${res.code ?? res.status}): ${res.reason ?? ""}\n`);
      }
      continue;
    }

    if (res.changed) {
      needsFormatCount += 1;
      if (modeDiff) {
        io.stdout(formatUnifiedDiff(path.relative(process.cwd(), filePath) || filePath, decoded.text, res.text));
      } else if (modeWrite) {
        try {
          writeFileAtomic(filePath, res.text, readRes.identity);
          writtenCount += 1;
          if (!quiet) io.stdout(`formatted ${filePath}\n`);
        } catch (err) {
          io.stderr(`Failed to write ${filePath}: ${err instanceof Error ? err.message : String(err)}\n`);
          ioErrorCount += 1;
        }
      } else if (modeCheck && !quiet) {
        io.stdout(`would format ${filePath}\n`);
      }
    }
  }

  if (ioErrorCount > 0) return 3;
  if (strict && (abstainedCount > 0 || collected.skippedSymlinks > 0 || collected.capHit)) return 1;
  if (modeCheck && needsFormatCount > 0) return 1;
  if (!quiet && modeWrite) {
    io.stderr(`mdl-fmt: checked ${collected.files.length} file(s), formatted ${writtenCount}, abstained ${abstainedCount}\n`);
  }
  return 0;
}

if (require.main === module) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`mdl-fmt fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 3;
    });
}
