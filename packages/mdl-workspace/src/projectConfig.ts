import {
  AnalysisConfig,
  AnalysisProfile,
  DEFAULT_ANALYSIS_CONFIG,
  RuleSeverity,
  validateConfig,
} from "@mdl-tools/analysis";
import { HARD_MAX_FILE_SIZE } from "@mdl-tools/syntax";
import { compileGlob } from "./glob";

export interface WorkspaceLimits {
  maxFileSize?: number;
  maxFiles?: number;
  maxTotalBytes?: number;
}

export interface FormatConfig {
  indentSize?: number;
  useTabs?: boolean;
}

export interface ExecutionConfig {
  entryPoint?: string;
  workingDirectory?: string;
  args?: string[];
  env?: Record<string, string>;
  testPattern?: string;
}

export const FORBIDDEN_PROJECT_ENV_KEYS = new Set([
  "PATH",
  "PATHEXT",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "PLTCOLLECTS",
  "PLTADDONDIR",
  "PLTUSERHOME",
  "PLTCONFIGDIR",
  "PLTCOMPILEDROOTS",
  "PLT_EXTENSION_LIB_PATHS",
  "PLTPLANETDIR",
  "RACKET_EXE",
]);

export type TestFrameworkMode = "legacy-markers" | "native";

export interface MdlProjectConfig {
  schemaVersion: 1;
  profile: AnalysisProfile;
  testFramework?: TestFrameworkMode;
  runtimeRevision?: string;
  sourceRoots: string[];
  entryPoints: string[];
  include: string[];
  exclude: string[];
  pathMappings: Record<string, string>;
  rules: Record<string, RuleSeverity>;
  styleRules: Record<string, RuleSeverity>;
  limits: WorkspaceLimits;
  format?: FormatConfig;
  execution?: ExecutionConfig;
}

export const DEFAULT_PROJECT_CONFIG: MdlProjectConfig = {
  schemaVersion: 1,
  profile: DEFAULT_ANALYSIS_CONFIG.profile,
  sourceRoots: ["."],
  entryPoints: [],
  include: ["**/*.mdl", "**/*.mud"],
  exclude: ["**/.git/**", "**/node_modules/**"],
  pathMappings: {},
  rules: { ...DEFAULT_ANALYSIS_CONFIG.rules },
  styleRules: { ...DEFAULT_ANALYSIS_CONFIG.styleRules },
  limits: {},
};

const hasOwn = Object.prototype.hasOwnProperty;
const ALLOWED_TOP_KEYS = new Set([
  "schemaVersion",
  "profile",
  "testFramework",
  "runtimeRevision",
  "sourceRoots",
  "entryPoints",
  "include",
  "exclude",
  "pathMappings",
  "rules",
  "styleRules",
  "limits",
  "format",
  "execution",
]);

function isSafeRelativePath(p: string): boolean {
  if (!p || typeof p !== "string") return false;
  if (/^[a-zA-Z]+:\/\//.test(p)) return false; // reject URLs
  const norm = p.replace(/\\/g, "/");
  if (norm.startsWith("/") || /^[a-zA-Z]:/.test(norm)) return false;
  const parts = norm.split("/");
  return !parts.some((seg) => seg === "..");
}

export const HARD_MAX_SOURCE_ROOTS = 32;
export const HARD_MAX_GLOB_LIST = 64;

function validateStringArray(
  val: unknown,
  field: string,
  errors: string[],
  requireSafeRelative = false,
  maxItems?: number
): string[] | undefined {
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || !val.every((x) => typeof x === "string")) {
    errors.push(`'${field}' must be an array of strings.`);
    return undefined;
  }
  const deduped = [...new Set(val)];
  if (maxItems !== undefined && deduped.length > maxItems) {
    errors.push(`'${field}' exceeds maximum of ${maxItems} entries.`);
  }
  if (requireSafeRelative) {
    for (const item of deduped) {
      if (!isSafeRelativePath(item)) {
        errors.push(`'${field}' contains unsafe or absolute path '${item}'.`);
      }
    }
  }
  return deduped;
}

export function validateProjectConfig(raw: unknown): {
  valid: boolean;
  config: MdlProjectConfig;
  errors: string[];
} {
  const errors: string[] = [];
  const config: MdlProjectConfig = {
    schemaVersion: 1,
    profile: DEFAULT_PROJECT_CONFIG.profile,
    sourceRoots: [...DEFAULT_PROJECT_CONFIG.sourceRoots],
    entryPoints: [],
    include: [...DEFAULT_PROJECT_CONFIG.include],
    exclude: [...DEFAULT_PROJECT_CONFIG.exclude],
    pathMappings: {},
    rules: { ...DEFAULT_PROJECT_CONFIG.rules },
    styleRules: { ...DEFAULT_PROJECT_CONFIG.styleRules },
    limits: {},
  };

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, config, errors: ["Project config must be a JSON object."] };
  }

  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      errors.push(`Unknown project config key: '${key}'.`);
    }
  }

  if (hasOwn.call(obj, "schemaVersion") && obj.schemaVersion !== undefined) {
    if (obj.schemaVersion !== 1) {
      errors.push(`Unsupported schemaVersion '${String(obj.schemaVersion)}'; expected 1.`);
    }
  }

  // Reuse @mdl-tools/analysis validateConfig for shared fields
  const sharedCandidate: Record<string, unknown> = {};
  if (hasOwn.call(obj, "profile") && obj.profile !== undefined) sharedCandidate.profile = obj.profile;
  if (hasOwn.call(obj, "rules") && obj.rules !== undefined) sharedCandidate.rules = obj.rules;
  if (hasOwn.call(obj, "styleRules") && obj.styleRules !== undefined) {
    sharedCandidate.styleRules = obj.styleRules;
  }
  const sharedRes = validateConfig(sharedCandidate);
  errors.push(...sharedRes.errors);
  config.profile = sharedRes.config.profile;
  config.rules = sharedRes.config.rules;
  config.styleRules = sharedRes.config.styleRules;

  if (hasOwn.call(obj, "runtimeRevision") && obj.runtimeRevision !== undefined) {
    if (typeof obj.runtimeRevision !== "string") {
      errors.push("'runtimeRevision' must be a string.");
    } else {
      config.runtimeRevision = obj.runtimeRevision;
    }
  }

  if (hasOwn.call(obj, "testFramework") && obj.testFramework !== undefined) {
    if (obj.testFramework !== "legacy-markers" && obj.testFramework !== "native") {
      errors.push("'testFramework' must be 'legacy-markers' or 'native'.");
    } else {
      config.testFramework = obj.testFramework;
    }
  }

  const sr = validateStringArray(obj.sourceRoots, "sourceRoots", errors, true, HARD_MAX_SOURCE_ROOTS);
  if (sr) config.sourceRoots = sr;

  const ep = validateStringArray(obj.entryPoints, "entryPoints", errors, true, HARD_MAX_GLOB_LIST);
  if (ep) config.entryPoints = ep;

  const inc = validateStringArray(obj.include, "include", errors, false, HARD_MAX_GLOB_LIST);
  if (inc) {
    for (const pat of inc) {
      try {
        compileGlob(pat);
      } catch (err) {
        errors.push(`Invalid include glob '${pat}': ${(err as Error).message}`);
      }
    }
    config.include = inc;
  }

  const exc = validateStringArray(obj.exclude, "exclude", errors, false, HARD_MAX_GLOB_LIST);
  if (exc) {
    for (const pat of exc) {
      try {
        compileGlob(pat);
      } catch (err) {
        errors.push(`Invalid exclude glob '${pat}': ${(err as Error).message}`);
      }
    }
    config.exclude = exc;
  }

  if (hasOwn.call(obj, "pathMappings") && obj.pathMappings !== undefined) {
    if (obj.pathMappings === null || typeof obj.pathMappings !== "object" || Array.isArray(obj.pathMappings)) {
      errors.push("'pathMappings' must be an object mapping historical specs to relative paths.");
    } else {
      const pm = obj.pathMappings as Record<string, unknown>;
      for (const key of Object.keys(pm)) {
        const val = pm[key];
        if (typeof val !== "string" || !isSafeRelativePath(val)) {
          errors.push(`Unsafe or non-string pathMappings target for '${key}': '${String(val)}'.`);
        } else {
          config.pathMappings[key] = val;
        }
      }
    }
  }

  if (hasOwn.call(obj, "limits") && obj.limits !== undefined) {
    if (obj.limits === null || typeof obj.limits !== "object" || Array.isArray(obj.limits)) {
      errors.push("'limits' must be an object.");
    } else {
      const lim = obj.limits as Record<string, unknown>;
      for (const k of Object.keys(lim)) {
        if (k !== "maxFileSize" && k !== "maxFiles" && k !== "maxTotalBytes") {
          errors.push(`Unknown limits key '${k}'.`);
          continue;
        }
        const v = lim[k];
        if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) {
          errors.push(`'limits.${k}' must be a positive integer.`);
        } else {
          config.limits[k] = v;
        }
      }
    }
  }

  if (hasOwn.call(obj, "format") && obj.format !== undefined) {
    if (obj.format === null || typeof obj.format !== "object" || Array.isArray(obj.format)) {
      errors.push("'format' must be an object.");
    } else {
      const fmt = obj.format as Record<string, unknown>;
      const fmtCfg: FormatConfig = {};
      for (const k of Object.keys(fmt)) {
        if (k !== "indentSize" && k !== "useTabs") {
          errors.push(`Unknown format config key: '${k}'.`);
        }
      }
      if (hasOwn.call(fmt, "indentSize") && fmt.indentSize !== undefined) {
        if (
          typeof fmt.indentSize !== "number" ||
          !Number.isInteger(fmt.indentSize) ||
          fmt.indentSize < 1 ||
          fmt.indentSize > 8
        ) {
          errors.push("'format.indentSize' must be an integer between 1 and 8.");
        } else {
          fmtCfg.indentSize = fmt.indentSize;
        }
      }
      if (hasOwn.call(fmt, "useTabs") && fmt.useTabs !== undefined) {
        if (typeof fmt.useTabs !== "boolean") {
          errors.push("'format.useTabs' must be a boolean.");
        } else {
          fmtCfg.useTabs = fmt.useTabs;
        }
      }
      config.format = fmtCfg;
    }
  }

  if (hasOwn.call(obj, "execution") && obj.execution !== undefined) {
    if (obj.execution === null || typeof obj.execution !== "object" || Array.isArray(obj.execution)) {
      errors.push("'execution' must be an object.");
    } else {
      const ex = obj.execution as Record<string, unknown>;
      const exCfg: ExecutionConfig = {};
      const allowedExecKeys = new Set(["entryPoint", "workingDirectory", "args", "env", "testPattern"]);
      for (const k of Object.keys(ex)) {
        if (!allowedExecKeys.has(k)) {
          errors.push(`Unknown execution config key: '${k}'.`);
        }
      }
      if (hasOwn.call(ex, "entryPoint") && ex.entryPoint !== undefined) {
        if (typeof ex.entryPoint !== "string" || !isSafeRelativePath(ex.entryPoint)) {
          errors.push("'execution.entryPoint' must be a safe workspace-relative path.");
        } else {
          exCfg.entryPoint = ex.entryPoint;
        }
      }
      if (hasOwn.call(ex, "workingDirectory") && ex.workingDirectory !== undefined) {
        if (typeof ex.workingDirectory !== "string" || !isSafeRelativePath(ex.workingDirectory)) {
          errors.push("'execution.workingDirectory' must be a safe workspace-relative path.");
        } else {
          exCfg.workingDirectory = ex.workingDirectory;
        }
      }
      if (hasOwn.call(ex, "args") && ex.args !== undefined) {
        if (
          !Array.isArray(ex.args) ||
          ex.args.length > 128 ||
          !ex.args.every((a) => typeof a === "string" && a.length <= 4096 && !a.includes("\0"))
        ) {
          errors.push("'execution.args' must be an array of at most 128 strings (<= 4096 chars, no NUL bytes).");
        } else {
          exCfg.args = [...ex.args];
        }
      }
      if (hasOwn.call(ex, "env") && ex.env !== undefined) {
        if (ex.env === null || typeof ex.env !== "object" || Array.isArray(ex.env)) {
          errors.push("'execution.env' must be an object mapping variable names to strings.");
        } else {
          const envMap: Record<string, string> = {};
          const rawEnv = ex.env as Record<string, unknown>;
          for (const k of Object.keys(rawEnv)) {
            if (k === "__proto__" || k === "constructor" || k === "prototype") {
              errors.push(`Invalid execution.env key: '${k}'.`);
              continue;
            }
            if (k.length === 0 || k.includes("=") || k.includes("\0")) {
              errors.push(`Invalid execution.env key '${k}' (empty, '=', or NUL byte).`);
              continue;
            }
            if (FORBIDDEN_PROJECT_ENV_KEYS.has(k.toUpperCase())) {
              errors.push(`Forbidden execution.env key '${k}' (loader/executable hijacking risk).`);
              continue;
            }
            const v = rawEnv[k];
            if (typeof v !== "string" || v.length > 4096 || v.includes("\0")) {
              errors.push(`'execution.env.${k}' must be a string (<= 4096 chars, no NUL bytes).`);
              continue;
            }
            envMap[k] = v;
          }
          exCfg.env = envMap;
        }
      }
      if (hasOwn.call(ex, "testPattern") && ex.testPattern !== undefined) {
        if (typeof ex.testPattern !== "string" || ex.testPattern.length === 0) {
          errors.push("'execution.testPattern' must be a valid non-empty glob pattern.");
        } else {
          try {
            compileGlob(ex.testPattern);
            exCfg.testPattern = ex.testPattern;
          } catch {
            errors.push("'execution.testPattern' must be a valid non-empty glob pattern.");
          }
        }
      }
      config.execution = exCfg;
    }
  }

  return { valid: errors.length === 0, config, errors };
}

/**
 * Precedence: defaults < mdl.project.json < editor settings < CLI overrides.
 */
export function mergeAnalysisConfig(
  projectConfig: MdlProjectConfig,
  editorSettings?: Partial<AnalysisConfig>,
  cliOverrides?: Partial<AnalysisConfig>
): AnalysisConfig {
  const merged: AnalysisConfig = {
    profile: projectConfig.profile,
    rules: { ...DEFAULT_ANALYSIS_CONFIG.rules, ...projectConfig.rules },
    styleRules: { ...DEFAULT_ANALYSIS_CONFIG.styleRules, ...projectConfig.styleRules },
    maxFileSize: projectConfig.limits.maxFileSize,
  };

  if (editorSettings) {
    if (editorSettings.profile) merged.profile = editorSettings.profile;
    if (editorSettings.rules) Object.assign(merged.rules, editorSettings.rules);
    if (editorSettings.styleRules) Object.assign(merged.styleRules, editorSettings.styleRules);
    if (editorSettings.maxFileSize !== undefined) merged.maxFileSize = editorSettings.maxFileSize;
  }

  if (cliOverrides) {
    if (cliOverrides.profile) merged.profile = cliOverrides.profile;
    if (cliOverrides.rules) Object.assign(merged.rules, cliOverrides.rules);
    if (cliOverrides.styleRules) Object.assign(merged.styleRules, cliOverrides.styleRules);
    if (cliOverrides.maxFileSize !== undefined) merged.maxFileSize = cliOverrides.maxFileSize;
  }

  // Hard security limit always applies independently of precedence
  if (merged.maxFileSize !== undefined) {
    merged.maxFileSize = Math.min(merged.maxFileSize, HARD_MAX_FILE_SIZE);
  }

  return merged;
}
