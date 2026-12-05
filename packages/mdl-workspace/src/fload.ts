import * as fs from "node:fs";
import * as path from "node:path";
import { FloadCall } from "@mdl-tools/analysis";
import { canonicalizeRootPath, checkPathWithinRoot } from "./fsPolicy";

export type FloadStatus =
  | "resolved"
  | "conditional"
  | "dynamic"
  | "ambiguous"
  | "missing"
  | "external-blocked"
  | "historical-unmapped";

export interface FloadEdge {
  fromFile: string;
  start: number;
  end: number;
  requestedSpec?: string;
  targetPath?: string;
  status: FloadStatus;
  isConditional: boolean;
  reason?: string;
}

export const HARD_MAX_DEPENDENCY_DEPTH = 32;
const hasOwn = Object.prototype.hasOwnProperty;

function looksLikeHistoricalItsSpec(spec: string): boolean {
  // ITS device/dir punctuation (DSK:, DIR;, <DIR>) is always historical ITS
  if (/[;:<>]/.test(spec)) return true;
  // Space-separated FN1 FN2 (e.g. "PRIM NBIN") without path separators or modern extensions
  if (/\s/.test(spec)) {
    const hasSlash = spec.includes("/") || spec.includes("\\");
    const hasModernExt = /\.(mdl|mud)$/i.test(spec.trim());
    return !hasSlash && !hasModernExt;
  }
  return false;
}

export function resolveFloadEdge(
  fromFile: string,
  call: FloadCall,
  rootPath: string,
  sourceRoots: string[] = ["."],
  pathMappings: Record<string, string> = {}
): FloadEdge {
  const baseEdge = {
    fromFile,
    start: call.start,
    end: call.end,
    requestedSpec: call.literalPath,
    isConditional: call.isConditional,
  };

  if (call.isDynamic || call.literalPath === undefined) {
    return {
      ...baseEdge,
      status: "dynamic",
      reason: "FLOAD argument is not a static string literal.",
    };
  }

  const rawSpec = call.literalPath;
  const canonicalRoot = canonicalizeRootPath(rootPath);
  if (!canonicalRoot) {
    return {
      ...baseEdge,
      status: "external-blocked",
      reason: "Workspace root could not be canonicalized.",
    };
  }

  // 1. Check explicit pathMappings first
  let mappedSpec: string | undefined;
  if (hasOwn.call(pathMappings, rawSpec)) {
    mappedSpec = pathMappings[rawSpec];
  }

  const specToResolve = mappedSpec ?? rawSpec;

  // 2. Reject URLs, NUL bytes, absolute paths, and parent-directory escapes ('..')
  if (specToResolve.includes("\0") || /^[a-zA-Z]+:\/\//.test(specToResolve)) {
    return {
      ...baseEdge,
      status: "external-blocked",
      reason: "Network, URI schemes, or NUL bytes are blocked in static FLOAD resolution.",
    };
  }

  if (!mappedSpec && looksLikeHistoricalItsSpec(specToResolve)) {
    return {
      ...baseEdge,
      status: "historical-unmapped",
      reason: `Historical ITS path '${rawSpec}' requires an explicit entry in pathMappings.`,
    };
  }

  const normalized = specToResolve.replace(/\\/g, "/");
  if (path.isAbsolute(specToResolve) || normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    return {
      ...baseEdge,
      status: "external-blocked",
      reason: "Absolute paths are not permitted in static FLOAD resolution.",
    };
  }

  const segments = normalized.split("/");
  if (segments.some((s) => s === "..")) {
    return {
      ...baseEdge,
      status: "external-blocked",
      reason: "Parent directory traversal ('..') is blocked in static FLOAD resolution.",
    };
  }

  // 3. Candidate base directories: if mapped, resolve from workspace root; otherwise from fromFile dir + sourceRoots
  const baseDirs: string[] = mappedSpec
    ? [canonicalRoot]
    : [
        path.dirname(path.resolve(fromFile)),
        ...sourceRoots.map((sr) => path.resolve(canonicalRoot, sr)),
      ];

  const existingTargets = new Set<string>();
  let anyBlocked = false;

  for (const baseDir of baseDirs) {
    const candidate = path.resolve(baseDir, normalized);
    const check = checkPathWithinRoot(canonicalRoot, candidate, rootPath);
    if (!check.ok) {
      anyBlocked = true;
      continue;
    }
    if (!check.exists) {
      continue;
    }
    try {
      const st = fs.lstatSync(check.canonicalPath);
      if (st.isSymbolicLink()) {
        anyBlocked = true;
        continue;
      }
      if (st.isFile()) {
        existingTargets.add(check.canonicalPath);
      }
    } catch {
      // File does not exist at this candidate
    }
  }

  if (existingTargets.size > 1) {
    return {
      ...baseEdge,
      status: "ambiguous",
      reason: `Multiple matching files found across sourceRoots for '${rawSpec}'.`,
    };
  }

  if (existingTargets.size === 1) {
    const [targetPath] = existingTargets;
    return {
      ...baseEdge,
      targetPath,
      status: call.isConditional ? "conditional" : "resolved",
    };
  }

  if (anyBlocked) {
    return {
      ...baseEdge,
      status: "external-blocked",
      reason: `Target '${rawSpec}' escapes workspace root or traverses a symlink/junction.`,
    };
  }

  return {
    ...baseEdge,
    status: "missing",
    reason: `Target '${rawSpec}' not found within workspace.`,
  };
}

export interface DependencyTraversalResult {
  reachableFiles: string[];
  cycles: string[][];
  depthExceeded: boolean;
}

export function traverseDependencies(
  entryFiles: string[],
  edgesByFile: Map<string, FloadEdge[]>,
  maxDepth = HARD_MAX_DEPENDENCY_DEPTH
): DependencyTraversalResult {
  const depthLimit = Math.min(maxDepth, HARD_MAX_DEPENDENCY_DEPTH);
  const reachable = new Set<string>();
  const cycles: string[][] = [];
  let depthExceeded = false;

  interface StackItem {
    file: string;
    pathStack: string[];
  }

  const work: StackItem[] = [];
  for (let i = entryFiles.length - 1; i >= 0; i--) {
    work.push({ file: path.resolve(entryFiles[i]), pathStack: [] });
  }

  while (work.length > 0) {
    const { file, pathStack } = work.pop()!;
    if (pathStack.length >= depthLimit) {
      depthExceeded = true;
      continue;
    }
    const idx = pathStack.indexOf(file);
    if (idx !== -1) {
      cycles.push([...pathStack.slice(idx), file]);
      continue;
    }
    if (reachable.has(file)) continue;
    reachable.add(file);

    const edges = edgesByFile.get(file) ?? [];
    const nextStack = [...pathStack, file];
    for (let i = edges.length - 1; i >= 0; i--) {
      const edge = edges[i];
      if ((edge.status === "resolved" || edge.status === "conditional") && edge.targetPath) {
        work.push({ file: edge.targetPath, pathStack: nextStack });
      }
    }
  }

  return {
    reachableFiles: [...reachable],
    cycles,
    depthExceeded,
  };
}
