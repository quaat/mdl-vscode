export const HARD_MAX_GLOB_LENGTH = 512;

type GlobToken =
  | { kind: "globstarSlash" }
  | { kind: "globstar" }
  | { kind: "star" }
  | { kind: "qmark" }
  | { kind: "lit"; ch: string };

function tokenizeGlob(pattern: string): GlobToken[] {
  if (pattern.length > HARD_MAX_GLOB_LENGTH) {
    throw new Error(`Glob pattern exceeds maximum length of ${HARD_MAX_GLOB_LENGTH} characters.`);
  }
  if (pattern.includes("\0")) {
    throw new Error("Glob pattern must not contain NUL bytes.");
  }

  const norm = pattern.replace(/\\/g, "/");
  const tokens: GlobToken[] = [];
  let i = 0;
  while (i < norm.length) {
    if (norm[i] === "*") {
      if (norm[i + 1] === "*") {
        // Collapse consecutive '*' beyond '**'
        let j = i + 2;
        while (j < norm.length && norm[j] === "*") j += 1;
        if (norm[j] === "/") {
          tokens.push({ kind: "globstarSlash" });
          i = j + 1;
        } else {
          tokens.push({ kind: "globstar" });
          i = j;
        }
      } else {
        // Collapse consecutive single '*'
        let j = i + 1;
        while (j < norm.length && norm[j] === "*" && norm[j + 1] !== "*") j += 1;
        tokens.push({ kind: "star" });
        i = j;
      }
    } else if (norm[i] === "?") {
      tokens.push({ kind: "qmark" });
      i += 1;
    } else {
      tokens.push({ kind: "lit", ch: norm[i] });
      i += 1;
    }
  }
  return tokens;
}

/**
 * Linear-time / polynomial-bounded non-backtracking DP glob matcher.
 * Immune to ReDoS on pathological patterns such as "a*a*a*...b".
 */
function matchTokens(tokens: GlobToken[], input: string): boolean {
  const m = tokens.length;
  const n = input.length;

  // dp[j] = whether tokens[0..i) matches input[0..j)
  let dp = new Uint8Array(n + 1);
  dp[0] = 1;

  for (let i = 0; i < m; i++) {
    const tok = tokens[i];
    const next = new Uint8Array(n + 1);

    if (tok.kind === "globstar") {
      // Matches 0 or more of any char (including '/')
      let seen = false;
      for (let j = 0; j <= n; j++) {
        if (dp[j]) seen = true;
        if (seen) next[j] = 1;
      }
    } else if (tok.kind === "globstarSlash") {
      // Matches 0 chars, OR any prefix ending with '/'
      for (let j = 0; j <= n; j++) {
        if (dp[j]) next[j] = 1;
      }
      let seen = false;
      for (let j = 0; j < n; j++) {
        if (dp[j]) seen = true;
        if (seen && input[j] === "/") {
          next[j + 1] = 1;
        }
      }
    } else if (tok.kind === "star") {
      // Matches 0 or more non-'/' chars
      let active = false;
      for (let j = 0; j <= n; j++) {
        if (dp[j]) active = true;
        if (active) next[j] = 1;
        if (j < n && input[j] === "/") {
          active = false;
        }
      }
    } else if (tok.kind === "qmark") {
      for (let j = 0; j < n; j++) {
        if (dp[j] && input[j] !== "/") {
          next[j + 1] = 1;
        }
      }
    } else {
      for (let j = 0; j < n; j++) {
        if (dp[j] && input[j] === tok.ch) {
          next[j + 1] = 1;
        }
      }
    }

    dp = next;
  }

  return dp[n] === 1;
}

export interface CompileGlobOptions {
  /**
   * When true, also matches if the pattern matches after any '/' boundary
   * (equivalent to `(?:^|/)pattern$`), used for CLI --include/--exclude globs.
   */
  matchSuffix?: boolean;
}

export function compileGlob(
  pattern: string,
  opts: CompileGlobOptions = {}
): (relPath: string) => boolean {
  const tokens = tokenizeGlob(pattern);
  const suffixTokens = opts.matchSuffix
    ? [{ kind: "globstarSlash" } as GlobToken, ...tokens]
    : tokens;

  return (relPath: string): boolean => {
    const norm = relPath.replace(/\\/g, "/");
    return matchTokens(suffixTokens, norm);
  };
}

export function matchGlob(
  pattern: string,
  relPath: string,
  opts: CompileGlobOptions = {}
): boolean {
  return compileGlob(pattern, opts)(relPath);
}
