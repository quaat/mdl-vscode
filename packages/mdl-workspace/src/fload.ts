import * as fs from "node:fs";
import * as path from "node:path";
import { FloadCall } from "@mdl-tools/analysis";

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

function isInsideRoot(canonicalRoot: string, canonicalCandidate: string): boolean {
  const rel = path.relative(canonicalRoot, canonicalCandidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realpathSafe(targetPath: string): string | undefined {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return undefined;
  }
}

/**
 * Resolves the canonical path of `candidate`, even if the leaf file does not exist yet,
 * by canonicalizing its deepest existing ancestor directory.
 * Returns undefined if any symlink/junction check fails or escapes `canonicalRoot`.
 */
function canonicalizeWithinRoot(canonicalRoot: string, candidate: string): string | undefined {
  const resolved = path.resolve(candidate);
  const direct = realpathSafe(resolved);
  if (direct) {
    return isInsideRoot(canonicalRoot, direct) ? direct : undefined;
  }

  // Walk up until an existing ancestor is found (handles parent-directory symlinks/junctions)
  let cur = resolved;
  const suffix: string[] = [];
  while (true) {
    const parent = path.dirname(cur);
    const rp = realpathSafe(cur);
    if (rp) {
      if (!isInsideRoot(canonicalRoot, rp)) {
        return undefined;
      }
      return path.join(rp, ...suffix.reverse());
    }
    if (parent === cur) {
      return undefined;
    }
    suffix.push(path.basename(cur));
    cur = parent;
  }
}

function looksLikeHistoricalItsSpec(spec: string): boolean {
  // ITS filenames typically have space-separated FN1 FN2, device colons (DSK:), semicolons (DIR;), or angle brackets
  return /[\s;:<>]/.test(spec);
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
  const canonicalRoot = realpathSafe(path.resolve(rootPath));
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

  // 2. Reject URLs, absolute paths, and parent-directory escapes ('..')
  if (/^[a-zA-Z]+:\/\//.test(specToResolve)) {
    return {
      ...baseEdge,
      status: "external-blocked",
      reason: "Network or URI schemes are blocked in static FLOAD resolution.",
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
    // Reject symlinks on the candidate or its intermediate relative components before realpathSync
    let candidateBlocked = false;
    const relFromRoot = path.relative(canonicalRoot, candidate);
    if (!relFromRoot.startsWith("..") && !path.isAbsolute(relFromRoot)) {
      let cur = canonicalRoot;
      for (const part of relFromRoot.split(path.sep)) {
        if (!part || part === ".") continue;
        cur = path.join(cur, part);
        try {
          if (fs.lstatSync(cur).isSymbolicLink()) {
            candidateBlocked = true;
            break;
          }
        } catch {
          break;
        }
      }
    }
    if (candidateBlocked) {
      anyBlocked = true;
      continue;
    }

    const canonical = canonicalizeWithinRoot(canonicalRoot, candidate);
    if (!canonical) {
      anyBlocked = true;
      continue;
    }
    try {
      const st = fs.lstatSync(canonical);
      if (st.isSymbolicLink()) {
        anyBlocked = true;
        continue;
      }
      if (st.isFile()) {
        existingTargets.add(canonical);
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

  const visit = (file: string, stack: string[]) => {
    if (stack.length >= depthLimit) {
      depthExceeded = true;
      return;
    }
    const idx = stack.indexOf(file);
    if (idx !== -1) {
      cycles.push([...stack.slice(idx), file]);
      return;
    }
    if (reachable.has(file)) return;
    reachable.add(file);

    const edges = edgesByFile.get(file) ?? [];
    const nextStack = [...stack, file];
    for (const edge of edges) {
      if ((edge.status === "resolved" || edge.status === "conditional") && edge.targetPath) {
        visit(edge.targetPath, nextStack);
      }
    }
  };

  for (const entry of entryFiles) {
    visit(path.resolve(entry), []);
  }

  return {
    reachableFiles: [...reachable],
    cycles,
    depthExceeded,
  };
}
