import * as fs from "node:fs";
import * as path from "node:path";
import { compileGlob } from "./glob";
import { MdlProjectConfig, validateProjectConfig } from "./projectConfig";

export const HARD_MAX_CONFIG_BYTES = 256 * 1024;
export const HARD_MAX_DIR_ENTRIES = 50_000;
export const HARD_MAX_TRAVERSAL_DEPTH = 64;
export const HARD_MAX_DOCUMENT_SYMBOLS = 2_000;
export const HARD_MAX_SYMBOL_DEPTH = 64;
export const HARD_MAX_REFERENCES = 1_000;
export const HARD_MAX_DEFINITIONS = 100;
export const HARD_MAX_SEMANTIC_TOKENS = 100_000;

export function isVirtualPath(p: string): boolean {
  return p.startsWith("\0virtual:");
}

export function isInsideRoot(canonicalRoot: string, canonicalCandidate: string): boolean {
  const rel = path.relative(canonicalRoot, canonicalCandidate);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel))
  );
}

export function canonicalizeRootPath(rootPath: string): string | undefined {
  if (!rootPath || isVirtualPath(rootPath) || rootPath.includes("\0")) {
    return undefined;
  }
  try {
    const resolved = path.resolve(rootPath);
    const canonical = fs.realpathSync(resolved);
    const st = fs.statSync(canonical);
    return st.isDirectory() ? canonical : undefined;
  } catch {
    return undefined;
  }
}

export type PathCheckResult =
  | { ok: true; canonicalPath: string; relPath: string; exists: boolean }
  | { ok: false; reason: string };

/**
 * Verifies that `candidatePath` is lexically contained within `canonicalRoot`
 * (or its non-canonical `rawRootPath` alias on platforms like macOS where `/var` -> `/private/var`),
 * contains NO symlink/junction segments between the root and the leaf BEFORE calling `realpathSync`,
 * and resolves canonically within `canonicalRoot`.
 */
export function checkPathWithinRoot(
  canonicalRoot: string,
  candidatePath: string,
  rawRootPath?: string
): PathCheckResult {
  if (!candidatePath || isVirtualPath(candidatePath) || candidatePath.includes("\0")) {
    return { ok: false, reason: "Virtual or NUL-containing paths are not filesystem paths." };
  }

  const resolvedCandidate = path.resolve(candidatePath);
  let rel = path.relative(canonicalRoot, resolvedCandidate);
  if (!isInsideRoot(canonicalRoot, resolvedCandidate)) {
    if (rawRootPath) {
      const resolvedRawRoot = path.resolve(rawRootPath);
      const rawRel = path.relative(resolvedRawRoot, resolvedCandidate);
      if (isInsideRoot(resolvedRawRoot, resolvedCandidate)) {
        rel = rawRel;
      } else {
        return { ok: false, reason: "Path is outside authorized workspace root." };
      }
    } else {
      return { ok: false, reason: "Path is outside authorized workspace root." };
    }
  }

  const parts = rel === "" ? [] : rel.split(path.sep).filter((p) => p && p !== ".");
  let cur = canonicalRoot;
  let exists = true;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === "..") {
      return { ok: false, reason: "Parent directory traversal ('..') is blocked." };
    }
    cur = path.join(cur, part);
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) {
        return { ok: false, reason: `Symlink/junction blocked at '${part}'.` };
      }
    } catch {
      exists = false;
      // Verify deepest existing ancestor is within canonicalRoot
      const ancestor = path.dirname(cur);
      try {
        const rp = fs.realpathSync(ancestor);
        if (!isInsideRoot(canonicalRoot, rp)) {
          return { ok: false, reason: "Ancestor escapes canonical workspace root." };
        }
      } catch {
        // Parent may also not exist yet; earlier segments were already checked
      }
      const remaining = parts.slice(i);
      return {
        ok: true,
        canonicalPath: path.join(cur, ...remaining.slice(1)),
        relPath: parts.join("/"),
        exists: false,
      };
    }
  }

  try {
    const rp = fs.realpathSync(cur);
    if (!isInsideRoot(canonicalRoot, rp)) {
      return { ok: false, reason: "Canonical path escapes workspace root." };
    }
    return {
      ok: true,
      canonicalPath: rp,
      relPath: parts.join("/"),
      exists,
    };
  } catch {
    return {
      ok: true,
      canonicalPath: cur,
      relPath: parts.join("/"),
      exists: false,
    };
  }
}

export type BoundedReadResult =
  | { ok: true; text: string; byteLength: number }
  | {
      ok: false;
      reason: string;
      code: "too-large" | "not-file" | "symlink" | "invalid-utf8" | "io-error";
    };

/**
 * Reads a regular file with O_NOFOLLOW (when available), fstat regular-file check,
 * pre-allocation size check, bounded chunked read, and fatal UTF-8 decoding.
 */
export function readBoundedRegularFile(
  canonicalPath: string,
  maxBytes: number
): BoundedReadResult {
  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(canonicalPath);
  } catch (err) {
    return { ok: false, code: "io-error", reason: (err as Error).message };
  }
  if (lst.isSymbolicLink()) {
    return { ok: false, code: "symlink", reason: "Refusing to read symbolic link." };
  }
  if (!lst.isFile()) {
    return { ok: false, code: "not-file", reason: "Target is not a regular file." };
  }
  if (lst.size > maxBytes) {
    return {
      ok: false,
      code: "too-large",
      reason: `File size ${lst.size} bytes exceeds limit of ${maxBytes} bytes.`,
    };
  }

  const noFollowFlag = (fs.constants as Record<string, number>).O_NOFOLLOW ?? 0;
  const nonBlockFlag = (fs.constants as Record<string, number>).O_NONBLOCK ?? 0;
  let fd: number | undefined;
  try {
    fd = fs.openSync(canonicalPath, fs.constants.O_RDONLY | noFollowFlag | nonBlockFlag);
    const fst = fs.fstatSync(fd);
    if (!fst.isFile()) {
      return { ok: false, code: "not-file", reason: "Opened descriptor is not a regular file." };
    }
    if (fst.size > maxBytes) {
      return {
        ok: false,
        code: "too-large",
        reason: `File size ${fst.size} bytes exceeds limit of ${maxBytes} bytes.`,
      };
    }

    const chunks: Buffer[] = [];
    const chunkSize = Math.min(65_536, maxBytes + 1);
    let totalRead = 0;
    while (totalRead <= maxBytes) {
      const buf = Buffer.allocUnsafe(Math.min(chunkSize, maxBytes - totalRead + 1));
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      totalRead += n;
      if (totalRead > maxBytes) {
        return {
          ok: false,
          code: "too-large",
          reason: `File grew past size limit (${maxBytes} bytes) during read.`,
        };
      }
      chunks.push(n === buf.length ? buf : buf.subarray(0, n));
    }

    const fullBuf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalRead);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text: string;
    try {
      text = decoder.decode(fullBuf);
    } catch {
      return { ok: false, code: "invalid-utf8", reason: "File is not valid UTF-8." };
    }

    return { ok: true, text, byteLength: totalRead };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ELOOP") {
      return { ok: false, code: "symlink", reason: "Refusing to follow symbolic link (ELOOP)." };
    }
    return { ok: false, code: "io-error", reason: (err as Error).message };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
  }
}

export function isEligibleRelPath(
  relPath: string,
  includeMatchers: Array<(p: string) => boolean>,
  excludeMatchers: Array<(p: string) => boolean>
): boolean {
  const norm = relPath.replace(/\\/g, "/");
  const segs = norm.split("/");
  if (segs.length > HARD_MAX_TRAVERSAL_DEPTH + 1) return false;
  if (segs.includes(".git") || segs.includes("node_modules")) return false;
  // Check both the full path and every ancestor directory prefix against excludeMatchers
  if (excludeMatchers.some((m) => m(norm))) return false;
  let prefix = "";
  for (let i = 0; i < segs.length - 1; i++) {
    prefix = prefix ? `${prefix}/${segs[i]}` : segs[i];
    if (excludeMatchers.some((m) => m(prefix))) return false;
  }
  return includeMatchers.some((m) => m(norm));
}

export function readBoundedRegularFileWithinRoot(
  canonicalRoot: string,
  relPath: string,
  maxBytes: number
): BoundedReadResult {
  const target = path.join(canonicalRoot, ...relPath.split("/"));
  const check = checkPathWithinRoot(canonicalRoot, target);
  if (!check.ok || !check.exists) {
    return {
      ok: false,
      code: check.ok ? "io-error" : "symlink",
      reason: check.ok ? "File no longer exists." : check.reason,
    };
  }
  const res = readBoundedRegularFile(check.canonicalPath, maxBytes);
  if (res.ok) {
    try {
      const rp = fs.realpathSync(check.canonicalPath);
      if (!isInsideRoot(canonicalRoot, rp)) {
        return { ok: false, code: "symlink", reason: "Canonical path escaped workspace root during read." };
      }
    } catch {
      return { ok: false, code: "io-error", reason: "Failed to re-verify canonical path." };
    }
  }
  return res;
}

/**
 * Reads up to `maxBytes` from a regular file within `canonicalRoot` without rejecting
 * files whose total size exceeds `maxBytes`. Uses O_NOFOLLOW/O_NONBLOCK and re-verifies
 * that the canonical path stayed inside `canonicalRoot`.
 */
export function readBoundedFilePrefixWithinRoot(
  canonicalRoot: string,
  relPath: string,
  maxBytes: number
): BoundedReadResult {
  const target = path.join(canonicalRoot, ...relPath.split("/"));
  const check = checkPathWithinRoot(canonicalRoot, target);
  if (!check.ok || !check.exists) {
    return {
      ok: false,
      code: check.ok ? "io-error" : "symlink",
      reason: check.ok ? "File no longer exists." : check.reason,
    };
  }
  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(check.canonicalPath);
  } catch (err) {
    return { ok: false, code: "io-error", reason: (err as Error).message };
  }
  if (lst.isSymbolicLink()) {
    return { ok: false, code: "symlink", reason: "Refusing to read symbolic link." };
  }
  if (!lst.isFile()) {
    return { ok: false, code: "not-file", reason: "Target is not a regular file." };
  }

  const noFollowFlag = (fs.constants as Record<string, number>).O_NOFOLLOW ?? 0;
  const nonBlockFlag = (fs.constants as Record<string, number>).O_NONBLOCK ?? 0;
  let fd: number | undefined;
  try {
    fd = fs.openSync(check.canonicalPath, fs.constants.O_RDONLY | noFollowFlag | nonBlockFlag);
    const fst = fs.fstatSync(fd);
    if (!fst.isFile()) {
      return { ok: false, code: "not-file", reason: "Opened descriptor is not a regular file." };
    }
    const toRead = Math.max(0, Math.min(maxBytes, fst.size));
    const buf = Buffer.allocUnsafe(toRead);
    let offset = 0;
    while (offset < toRead) {
      const n = fs.readSync(fd, buf, offset, toRead - offset, null);
      if (n === 0) break;
      offset += n;
    }
    const slice = offset === toRead ? buf : buf.subarray(0, offset);
    // Trim any incomplete trailing UTF-8 sequence if truncated at maxBytes
    let end = slice.length;
    if (end === maxBytes && fst.size > maxBytes) {
      let i = end - 1;
      while (i >= 0 && i >= end - 4 && (slice[i]! & 0xc0) === 0x80) {
        i--;
      }
      if (i >= 0 && slice[i]! >= 0xc0) {
        const b = slice[i]!;
        const expectedLen = (b & 0xe0) === 0xc0 ? 2 : (b & 0xf0) === 0xe0 ? 3 : (b & 0xf8) === 0xf0 ? 4 : 1;
        if (end - i < expectedLen) {
          end = i;
        }
      }
    }
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text: string;
    try {
      text = decoder.decode(slice.subarray(0, end));
    } catch {
      return { ok: false, code: "invalid-utf8", reason: "File prefix is not valid UTF-8." };
    }
    try {
      const rp = fs.realpathSync(check.canonicalPath);
      if (!isInsideRoot(canonicalRoot, rp)) {
        return { ok: false, code: "symlink", reason: "Canonical path escaped workspace root during read." };
      }
    } catch {
      return { ok: false, code: "io-error", reason: "Failed to re-verify canonical path." };
    }
    return { ok: true, text, byteLength: offset };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ELOOP") {
      return { ok: false, code: "symlink", reason: "Refusing to follow symbolic link (ELOOP)." };
    }
    return { ok: false, code: "io-error", reason: (err as Error).message };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
  }
}

export type DiskAdmissionResult =
  | {
      admitted: true;
      canonicalPath: string;
      relPath: string;
      text: string;
      byteLength: number;
    }
  | {
      admitted: false;
      reason: string;
      code: "outside-root" | "excluded" | "too-large" | "not-file" | "symlink" | "invalid-utf8" | "io-error";
    };

export function admitWorkspaceDiskFile(
  canonicalRoot: string,
  candidatePath: string,
  projectConfig: MdlProjectConfig,
  maxFileSize: number,
  rawRootPath?: string
): DiskAdmissionResult {
  const pathCheck = checkPathWithinRoot(canonicalRoot, candidatePath, rawRootPath);
  if (!pathCheck.ok) {
    return { admitted: false, code: "outside-root", reason: pathCheck.reason };
  }
  if (!pathCheck.exists) {
    return { admitted: false, code: "io-error", reason: "File does not exist." };
  }

  const includeMatchers = projectConfig.include.map((p) => compileGlob(p));
  const excludeMatchers = projectConfig.exclude.map((p) => compileGlob(p));
  if (!isEligibleRelPath(pathCheck.relPath, includeMatchers, excludeMatchers)) {
    return { admitted: false, code: "excluded", reason: "Path excluded by project include/exclude rules." };
  }

  const readRes = readBoundedRegularFileWithinRoot(canonicalRoot, pathCheck.relPath, maxFileSize);
  if (!readRes.ok) {
    return { admitted: false, code: readRes.code, reason: readRes.reason };
  }

  return {
    admitted: true,
    canonicalPath: pathCheck.canonicalPath,
    relPath: pathCheck.relPath,
    text: readRes.text,
    byteLength: readRes.byteLength,
  };
}

export interface ProjectConfigLoadResult {
  exists: boolean;
  valid: boolean;
  config: MdlProjectConfig;
  errors: string[];
}

export function readProjectConfigFile(
  canonicalRoot: string,
  defaultConfig: MdlProjectConfig
): ProjectConfigLoadResult {
  const cfgPath = path.join(canonicalRoot, "mdl.project.json");
  const check = checkPathWithinRoot(canonicalRoot, cfgPath);
  if (!check.ok) {
    return {
      exists: true,
      valid: false,
      config: { ...defaultConfig },
      errors: [`Unsafe mdl.project.json: ${check.reason}`],
    };
  }
  if (!check.exists) {
    return {
      exists: false,
      valid: true,
      config: { ...defaultConfig },
      errors: [],
    };
  }

  const readRes = readBoundedRegularFileWithinRoot(canonicalRoot, "mdl.project.json", HARD_MAX_CONFIG_BYTES);
  if (!readRes.ok) {
    return {
      exists: true,
      valid: false,
      config: { ...defaultConfig },
      errors: [`Failed to read mdl.project.json: ${readRes.reason}`],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readRes.text);
  } catch (err) {
    return {
      exists: true,
      valid: false,
      config: { ...defaultConfig },
      errors: [`Invalid JSON in mdl.project.json: ${(err as Error).message}`],
    };
  }

  const res = validateProjectConfig(parsed);
  return {
    exists: true,
    valid: res.valid,
    config: res.valid ? res.config : { ...defaultConfig },
    errors: res.errors,
  };
}
