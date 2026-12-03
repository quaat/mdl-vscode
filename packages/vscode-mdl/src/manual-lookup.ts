export interface ManualRef {
  section: string;
  url: string;
}

export interface ManualEntry {
  primary: ManualRef[];
  secondary: ManualRef[];
}

export interface ManualIndex {
  baseUrl: string;
  entries: Record<string, ManualEntry>;
}

export interface ResolvedManualTargets {
  key?: string;
  primary: ManualRef[];
  secondary: ManualRef[];
}

export function validateManualBaseUrl(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return undefined;
    }
    const normalized = parsed.toString();
    return normalized.endsWith("/") ? normalized : `${normalized}/`;
  } catch {
    return undefined;
  }
}

/**
 * Resolves a token or symbol name against the manual index:
 * 1. Exact text (e.g. `"AUX"`, `#DECL`, `!-`)
 * 2. Stripped of leading prefixes (`. , ' ! %`) and `!-` trailers, case-sensitive
 * 3. Upper-cased stripped name
 */
const hasOwn = Object.prototype.hasOwnProperty;

export function resolveManualTargets(
  rawText: string,
  index: ManualIndex
): ResolvedManualTargets {
  const trimmed = rawText.trim();
  if (trimmed.length > 0 && hasOwn.call(index.entries, trimmed)) {
    const e = index.entries[trimmed];
    return { key: trimmed, primary: e.primary, secondary: e.secondary };
  }

  let stripped = trimmed.replace(/^[.,'!%]+/, "");
  const trailerIdx = stripped.indexOf("!-");
  if (trailerIdx > 0) {
    stripped = stripped.slice(0, trailerIdx);
  }
  stripped = stripped.replace(/\\(.)/g, "$1");

  if (stripped.length > 0 && hasOwn.call(index.entries, stripped)) {
    const e = index.entries[stripped];
    return { key: stripped, primary: e.primary, secondary: e.secondary };
  }

  const upper = stripped.toUpperCase();
  if (upper.length > 0 && hasOwn.call(index.entries, upper)) {
    const e = index.entries[upper];
    return { key: upper, primary: e.primary, secondary: e.secondary };
  }

  return { primary: [], secondary: [] };
}
