import * as fs from "node:fs";
import * as path from "node:path";
import {
  AnalysisConfig,
  AnalysisDiagnostic,
  AnalysisProfile,
  analyzeDocument,
  DEFAULT_ANALYSIS_CONFIG,
  KNOWN_RULE_IDS,
  RuleSeverity,
  validateConfig,
} from "@mdl-tools/analysis";
import { loadRegistry } from "@mdl-tools/registry";
import {
  DEFAULT_MAX_FILE_SIZE,
  HARD_MAX_DIAGNOSTICS,
  HARD_MAX_FILE_SIZE,
} from "@mdl-tools/syntax";
import {
  canonicalizeRootPath,
  checkPathWithinRoot,
  compileGlob,
  DEFAULT_PROJECT_CONFIG,
  HARD_MAX_CONFIG_BYTES,
  isInsideRoot,
  MdlProjectConfig,
  mergeAnalysisConfig,
  readBoundedRegularFile,
  validateProjectConfig,
} from "@mdl-tools/workspace";

declare const __MDL_LINT_VERSION__: string | undefined;

function getPackageVersion(): string {
  if (typeof __MDL_LINT_VERSION__ === "string") {
    return __MDL_LINT_VERSION__;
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

export type OutputFormat = "text" | "json" | "sarif";
export type FailThreshold = "error" | "warning" | "info" | "none";

export interface CliDiagnostic extends AnalysisDiagnostic {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

export interface FileLintResult {
  file: string;
  diagnostics: CliDiagnostic[];
}

export interface LintReport {
  version: 1;
  profile: AnalysisProfile;
  strict: boolean;
  incomplete: boolean;
  incompleteReasons: string[];
  summary: {
    files: number;
    skippedSymlinks: number;
    error: number;
    warning: number;
    info: number;
  };
  results: FileLintResult[];
}

const DEFAULT_MAX_FILES = 5_000;
const HARD_MAX_FILES = 20_000;
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const HARD_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_TRAVERSAL_DEPTH = 64;

const SEVERITY_RANK: Record<"info" | "warning" | "error", number> = {
  info: 1,
  warning: 2,
  error: 3,
};

const THRESHOLD_RANK: Record<FailThreshold, number> = {
  info: 1,
  warning: 2,
  error: 3,
  none: 99,
};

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
  matchSuffix = true
): { files: string[]; errors: string[]; skippedSymlinks: number; capHit: boolean } {
  const includeMatchers = includeGlobs.map((g) => compileGlob(g, { matchSuffix }));
  const excludeMatchers = excludeGlobs.map((g) => compileGlob(g, { matchSuffix }));
  const files = new Set<string>();
  const errors: string[] = [];
  let skippedSymlinks = 0;
  let capHit = false;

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
      if (matchesFilters(target, true)) {
        files.add(path.resolve(target));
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
      const stack: Array<{ dir: string; depth: number }> = [
        { dir: canonicalDirRoot, depth: 0 },
      ];
      while (stack.length > 0) {
        if (files.size >= maxFiles) {
          capHit = true;
          break;
        }
        const { dir, depth } = stack.pop()!;
        if (depth > MAX_TRAVERSAL_DEPTH) {
          errors.push(`Directory traversal depth limit (${MAX_TRAVERSAL_DEPTH}) exceeded at '${dir}'.`);
          continue;
        }
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (err) {
          errors.push(`Failed to read directory '${dir}': ${(err as Error).message}`);
          continue;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (entry.name === ".git" || entry.name === "node_modules") continue;
          const full = path.join(dir, entry.name);
          let est: fs.Stats;
          try {
            est = fs.lstatSync(full);
          } catch (err) {
            errors.push(`Failed to stat '${full}': ${(err as Error).message}`);
            continue;
          }
          if (est.isSymbolicLink()) {
            skippedSymlinks += 1;
            continue;
          }
          if (est.isDirectory()) {
            stack.push({ dir: full, depth: depth + 1 });
          } else if (est.isFile()) {
            const rel = path.relative(target, full);
            if (matchesFilters(rel, false)) {
              if (files.size >= maxFiles) {
                capHit = true;
                break;
              }
              files.add(full);
            }
          }
        }
      }
    }
  }

  return {
    files: [...files].sort((a, b) => a.localeCompare(b)),
    errors,
    skippedSymlinks,
    capHit,
  };
}

function toPortableUri(filePath: string): string {
  const rel = path.relative(process.cwd(), filePath).replace(/\\/g, "/");
  if (!rel || rel.startsWith("..")) {
    return filePath.replace(/\\/g, "/");
  }
  return rel;
}

function toSarif(report: LintReport, version: string): unknown {
  const rules = [...KNOWN_RULE_IDS].sort().map((id) => ({
    id,
    shortDescription: { text: `MDL diagnostic rule ${id}` },
  }));

  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "mdl-lint",
            version,
            rules,
          },
        },
        results: report.results.flatMap((r) =>
          r.diagnostics.map((d) => ({
            ruleId: d.code,
            level: d.severity === "error" ? "error" : d.severity === "warning" ? "warning" : "note",
            message: { text: `${d.message} [certainty: ${d.certainty}]` },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: r.file.replace(/\\/g, "/") },
                  region: {
                    startLine: Math.max(1, d.line),
                    startColumn: Math.max(1, d.column),
                    endLine: Math.max(1, d.endLine),
                    endColumn: Math.max(1, d.endColumn),
                  },
                },
              },
            ],
          }))
        ),
      },
    ],
  };
}

function parsePositiveInt(raw: string, flag: string): number | undefined {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) return undefined;
  return n;
}

function findNearestProjectConfig(targets: string[]): string | undefined {
  if (targets.length === 0) return undefined;
  let startDir: string;
  try {
    const resolved = path.resolve(targets[0]);
    const st = fs.lstatSync(resolved);
    startDir = st.isDirectory() ? resolved : path.dirname(resolved);
  } catch {
    return undefined;
  }
  let cur = startDir;
  while (true) {
    const candidate = path.join(cur, "mdl.project.json");
    try {
      const st = fs.lstatSync(candidate);
      if (st.isFile() && !st.isSymbolicLink()) {
        return candidate;
      }
    } catch {
      // Continue walking up
    }
    const parent = path.dirname(cur);
    if (parent === cur) return undefined;
    cur = parent;
  }
}

function isProjectConfigObject(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return (
    Object.prototype.hasOwnProperty.call(obj, "schemaVersion") ||
    Object.prototype.hasOwnProperty.call(obj, "sourceRoots") ||
    Object.prototype.hasOwnProperty.call(obj, "include") ||
    Object.prototype.hasOwnProperty.call(obj, "exclude") ||
    Object.prototype.hasOwnProperty.call(obj, "limits") ||
    Object.prototype.hasOwnProperty.call(obj, "pathMappings")
  );
}

export function runCli(argv: string[]): { exitCode: number; stdout: string; stderr: string } {
  const version = getPackageVersion();
  let format: OutputFormat = "text";
  let failOn: FailThreshold = "error";
  let configPath: string | undefined;
  let noProject = false;
  let profileOverride: AnalysisProfile | undefined;
  let strict = false;
  let quiet = false;
  let allowEmpty = false;
  let maxFileSizeArg: number | undefined;
  let maxFilesArg: number | undefined;
  let maxTotalBytesArg: number | undefined;
  let maxDiagnostics = HARD_MAX_DIAGNOSTICS;

  const ruleOverrides: Record<string, RuleSeverity> = {};
  const includeGlobs: string[] = [];
  const excludeGlobs: string[] = [];
  const targets: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      return {
        exitCode: 0,
        stdout:
          "Usage: mdl-lint [options] <file|dir>...\n" +
          "Options:\n" +
          "  --profile <historical|mdl-racket>   Analysis profile\n" +
          "  --config <path>                     JSON config file (mdl.project.json or AnalysisConfig)\n" +
          "  --no-project                        Disable auto-discovery of mdl.project.json\n" +
          "  --rule <ID>=<off|info|warning|error> Override rule severity\n" +
          "  --include <glob>                    Include glob\n" +
          "  --exclude <glob>                    Exclude glob\n" +
          "  --format <text|json|sarif>          Output format (default: text)\n" +
          "  --fail-on <error|warning|info|none> Exit 1 threshold (default: error)\n" +
          "  --strict                            Fail (exit 2) on any incomplete analysis\n" +
          "  --allow-empty                       Allow zero matched files without exit 2\n" +
          "  --quiet                             Suppress non-error text diagnostics\n" +
          "  --max-file-size <bytes>             Per-file byte limit (>= 1024)\n" +
          "  --max-files <n>                     Maximum files to analyze\n" +
          "  --max-total-bytes <bytes>           Maximum total bytes across all files\n" +
          "  --max-diagnostics <n>               Maximum total diagnostics emitted\n" +
          "  --version, -v                       Print version\n" +
          "Exit codes: 0=pass, 1=diagnostics>=threshold, 2=CLI/config/incomplete-strict error\n",
        stderr: "",
      };
    } else if (arg === "--version" || arg === "-v") {
      return { exitCode: 0, stdout: `${version}\n`, stderr: "" };
    } else if (arg === "--strict") {
      strict = true;
    } else if (arg === "--quiet" || arg === "-q") {
      quiet = true;
    } else if (arg === "--allow-empty") {
      allowEmpty = true;
    } else if (arg === "--no-project") {
      noProject = true;
    } else if (arg === "--format" && i + 1 < argv.length) {
      const v = argv[++i];
      if (v !== "text" && v !== "json" && v !== "sarif") {
        return { exitCode: 2, stdout: "", stderr: `Invalid --format: ${v}\n` };
      }
      format = v;
    } else if (arg === "--fail-on" && i + 1 < argv.length) {
      const v = argv[++i];
      if (v !== "error" && v !== "warning" && v !== "info" && v !== "none") {
        return { exitCode: 2, stdout: "", stderr: `Invalid --fail-on: ${v}\n` };
      }
      failOn = v;
    } else if (arg === "--profile" && i + 1 < argv.length) {
      const v = argv[++i];
      if (v !== "historical" && v !== "mdl-racket") {
        return { exitCode: 2, stdout: "", stderr: `Invalid --profile: ${v}\n` };
      }
      profileOverride = v;
    } else if (arg === "--config" && i + 1 < argv.length) {
      configPath = argv[++i];
    } else if (arg === "--rule" && i + 1 < argv.length) {
      const spec = argv[++i];
      const eq = spec.indexOf("=");
      if (eq <= 0) {
        return { exitCode: 2, stdout: "", stderr: `Invalid --rule: ${spec}\n` };
      }
      const id = spec.slice(0, eq);
      const sev = spec.slice(eq + 1);
      if (!KNOWN_RULE_IDS.has(id)) {
        return { exitCode: 2, stdout: "", stderr: `Unknown rule ID in --rule: ${id}\n` };
      }
      if (sev !== "off" && sev !== "info" && sev !== "warning" && sev !== "error") {
        return { exitCode: 2, stdout: "", stderr: `Invalid rule severity: ${sev}\n` };
      }
      ruleOverrides[id] = sev;
    } else if (arg === "--include" && i + 1 < argv.length) {
      includeGlobs.push(argv[++i]);
    } else if (arg === "--exclude" && i + 1 < argv.length) {
      excludeGlobs.push(argv[++i]);
    } else if (arg === "--max-file-size" && i + 1 < argv.length) {
      const n = parsePositiveInt(argv[++i], "--max-file-size");
      if (n === undefined || n < 1024) {
        return { exitCode: 2, stdout: "", stderr: "Invalid --max-file-size: expected integer >= 1024\n" };
      }
      maxFileSizeArg = Math.min(n, HARD_MAX_FILE_SIZE);
    } else if (arg === "--max-files" && i + 1 < argv.length) {
      const n = parsePositiveInt(argv[++i], "--max-files");
      if (n === undefined) {
        return { exitCode: 2, stdout: "", stderr: "Invalid --max-files: expected positive integer\n" };
      }
      maxFilesArg = Math.min(n, HARD_MAX_FILES);
    } else if (arg === "--max-total-bytes" && i + 1 < argv.length) {
      const n = parsePositiveInt(argv[++i], "--max-total-bytes");
      if (n === undefined) {
        return { exitCode: 2, stdout: "", stderr: "Invalid --max-total-bytes: expected positive integer\n" };
      }
      maxTotalBytesArg = Math.min(n, HARD_MAX_TOTAL_BYTES);
    } else if (arg === "--max-diagnostics" && i + 1 < argv.length) {
      const n = parsePositiveInt(argv[++i], "--max-diagnostics");
      if (n === undefined) {
        return { exitCode: 2, stdout: "", stderr: "Invalid --max-diagnostics: expected positive integer\n" };
      }
      maxDiagnostics = Math.min(n, HARD_MAX_DIAGNOSTICS);
    } else if (arg.startsWith("-")) {
      return { exitCode: 2, stdout: "", stderr: `Unknown option or missing value: ${arg}\n` };
    } else {
      targets.push(arg);
    }
  }

  if (targets.length === 0) {
    return { exitCode: 2, stdout: "", stderr: "No input files or directories specified.\n" };
  }

  const effectiveConfigPath = configPath ?? (noProject ? undefined : findNearestProjectConfig(targets));
  let projectConfig: MdlProjectConfig | undefined;
  let config: AnalysisConfig = {
    profile: DEFAULT_ANALYSIS_CONFIG.profile,
    rules: { ...DEFAULT_ANALYSIS_CONFIG.rules },
    styleRules: { ...DEFAULT_ANALYSIS_CONFIG.styleRules },
  };

  if (effectiveConfigPath) {
    if (hasSymlinkParent(effectiveConfigPath)) {
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Unsafe config path (symlink/junction blocked): '${effectiveConfigPath}'\n`,
      };
    }
    const cfgRead = readBoundedRegularFile(path.resolve(effectiveConfigPath), HARD_MAX_CONFIG_BYTES);
    if (!cfgRead.ok) {
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Failed to read config '${effectiveConfigPath}': ${cfgRead.reason}\n`,
      };
    }
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(cfgRead.text);
    } catch (err) {
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Failed to parse JSON config '${effectiveConfigPath}': ${(err as Error).message}\n`,
      };
    }

    if (isProjectConfigObject(rawJson) || path.basename(effectiveConfigPath) === "mdl.project.json") {
      const validated = validateProjectConfig(rawJson);
      if (!validated.valid) {
        return {
          exitCode: 2,
          stdout: "",
          stderr: `Invalid project config '${effectiveConfigPath}': ${validated.errors.join("; ")}\n`,
        };
      }
      projectConfig = validated.config;
    } else {
      const validated = validateConfig(rawJson);
      if (!validated.valid) {
        return {
          exitCode: 2,
          stdout: "",
          stderr: `Invalid config '${effectiveConfigPath}': ${validated.errors.join("; ")}\n`,
        };
      }
      config = validated.config;
    }
  }

  const cliOverrides: Partial<AnalysisConfig> = {};
  if (profileOverride) cliOverrides.profile = profileOverride;
  if (maxFileSizeArg !== undefined) cliOverrides.maxFileSize = maxFileSizeArg;
  if (Object.keys(ruleOverrides).length > 0) {
    cliOverrides.rules = {};
    cliOverrides.styleRules = {};
    for (const [id, sev] of Object.entries(ruleOverrides)) {
      if (id.startsWith("MDL-STY-")) cliOverrides.styleRules[id] = sev;
      else cliOverrides.rules[id] = sev;
    }
  }

  if (projectConfig) {
    config = mergeAnalysisConfig(projectConfig, undefined, cliOverrides);
  } else {
    if (cliOverrides.profile) config.profile = cliOverrides.profile;
    if (cliOverrides.maxFileSize !== undefined) config.maxFileSize = cliOverrides.maxFileSize;
    if (cliOverrides.rules) Object.assign(config.rules, cliOverrides.rules);
    if (cliOverrides.styleRules) Object.assign(config.styleRules, cliOverrides.styleRules);
  }

  const maxFiles = Math.min(
    maxFilesArg ?? projectConfig?.limits.maxFiles ?? DEFAULT_MAX_FILES,
    HARD_MAX_FILES
  );
  const maxTotalBytes = Math.min(
    maxTotalBytesArg ?? projectConfig?.limits.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
    HARD_MAX_TOTAL_BYTES
  );

  const effectiveInclude =
    includeGlobs.length > 0 ? includeGlobs : projectConfig ? projectConfig.include : [];
  const effectiveExclude =
    excludeGlobs.length > 0 ? excludeGlobs : projectConfig ? projectConfig.exclude : [];
  const matchSuffix = includeGlobs.length > 0 || excludeGlobs.length > 0 || !projectConfig;

  let collected: ReturnType<typeof collectFiles>;
  try {
    collected = collectFiles(targets, effectiveInclude, effectiveExclude, maxFiles, matchSuffix);
  } catch (err) {
    return { exitCode: 2, stdout: "", stderr: `Invalid glob filter: ${(err as Error).message}\n` };
  }
  if (collected.errors.length > 0) {
    return { exitCode: 2, stdout: "", stderr: collected.errors.join("\n") + "\n" };
  }

  if (collected.files.length === 0 && !allowEmpty) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: "No matching MDL files found (pass --allow-empty to allow empty inventories).\n",
    };
  }

  const registry = loadRegistry();
  const results: FileLintResult[] = [];
  const incompleteReasons: string[] = [];
  if (collected.skippedSymlinks > 0) {
    incompleteReasons.push(`skipped ${collected.skippedSymlinks} symlink(s)`);
  }
  if (collected.capHit) {
    incompleteReasons.push(`file count limit (${maxFiles}) reached`);
  }

  const summary = {
    files: collected.files.length,
    skippedSymlinks: collected.skippedSymlinks,
    error: 0,
    warning: 0,
    info: 0,
  };
  let maxRank = 0;
  let totalBytesRead = 0;
  let totalDiagnosticsEmitted = 0;
  const maxBytesLimit = Math.min(
    config.maxFileSize ?? DEFAULT_MAX_FILE_SIZE,
    HARD_MAX_FILE_SIZE
  );

  for (const file of collected.files) {
    const relFile = toPortableUri(file);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(file);
    } catch (err) {
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Failed to stat '${file}': ${(err as Error).message}\n`,
      };
    }
    if (st.isSymbolicLink()) {
      summary.skippedSymlinks += 1;
      incompleteReasons.push(`symlink appeared during traversal: ${relFile}`);
      continue;
    }

    const fileBytes = st.size;
    const remainingBudget = maxTotalBytes - totalBytesRead;
    if (remainingBudget <= 0 || fileBytes > remainingBudget) {
      incompleteReasons.push(`total byte limit (${maxTotalBytes}) exceeded at ${relFile}`);
      break;
    }

    let diags: CliDiagnostic[];
    if (fileBytes > maxBytesLimit) {
      incompleteReasons.push(`file size limit (${maxBytesLimit} bytes) exceeded: ${relFile}`);
      summary.warning += 1;
      maxRank = Math.max(maxRank, SEVERITY_RANK.warning);
      diags = [
        {
          code: "MDL-LIM-001",
          message: `File size ${fileBytes} bytes exceeds physical limit of ${maxBytesLimit}`,
          start: 0,
          end: 0,
          severity: "warning",
          certainty: "proven",
          line: 1,
          column: 1,
          endLine: 1,
          endColumn: 1,
        },
      ];
    } else {
      const readLimit = Math.min(maxBytesLimit, remainingBudget);
      const readRes = readBoundedRegularFile(file, readLimit);
      if (!readRes.ok) {
        if (readRes.code === "symlink") {
          summary.skippedSymlinks += 1;
          incompleteReasons.push(`symlink appeared during traversal: ${relFile}`);
          continue;
        }
        if (readRes.code === "invalid-utf8") {
          incompleteReasons.push(`invalid UTF-8 encoding: ${relFile}`);
          return {
            exitCode: 2,
            stdout: "",
            stderr: `Invalid UTF-8 encoding in '${relFile}'\n`,
          };
        }
        if (readRes.code === "too-large") {
          if (readLimit < maxBytesLimit) {
            incompleteReasons.push(`total byte limit (${maxTotalBytes}) exceeded at ${relFile}`);
            break;
          }
          incompleteReasons.push(`file grew past size limit during read: ${relFile}`);
          summary.warning += 1;
          maxRank = Math.max(maxRank, SEVERITY_RANK.warning);
          diags = [
            {
              code: "MDL-LIM-001",
              message: readRes.reason,
              start: 0,
              end: 0,
              severity: "warning",
              certainty: "proven",
              line: 1,
              column: 1,
              endLine: 1,
              endColumn: 1,
            },
          ];
        } else {
          return {
            exitCode: 2,
            stdout: "",
            stderr: `Failed to read '${file}': ${readRes.reason}\n`,
          };
        }
      } else {
        totalBytesRead += readRes.byteLength;
        const text = readRes.text;

        const analysis = analyzeDocument(text, config, registry);
        if (
          analysis.doc.tooLarge ||
          analysis.doc.diagnostics.some((d) => d.code === "MDL-LIM-001")
        ) {
          incompleteReasons.push(`logical source limit reached: ${relFile}`);
        }
        diags = analysis.diagnostics
          .map((d) => {
            const s = analysis.lineIndex.positionAt(d.start);
            const e = analysis.lineIndex.positionAt(d.end);
            return {
              ...d,
              line: s.line + 1,
              column: s.character + 1,
              endLine: e.line + 1,
              endColumn: e.character + 1,
            };
          })
          .sort((a, b) => a.start - b.start || a.end - b.end || a.code.localeCompare(b.code));

        if (totalDiagnosticsEmitted + diags.length > maxDiagnostics) {
          const allowed = Math.max(0, maxDiagnostics - totalDiagnosticsEmitted);
          diags = diags.slice(0, allowed);
          incompleteReasons.push(`diagnostic output truncated at ${maxDiagnostics}`);
        }
        for (const d of diags) {
          summary[d.severity] += 1;
          maxRank = Math.max(maxRank, SEVERITY_RANK[d.severity]);
        }
        totalDiagnosticsEmitted += diags.length;
      }
    }

    results.push({
      file: relFile,
      diagnostics: diags,
    });
  }

  const incomplete = incompleteReasons.length > 0;
  const report: LintReport = {
    version: 1,
    profile: config.profile,
    strict,
    incomplete,
    incompleteReasons,
    summary,
    results,
  };

  let stdout = "";
  if (format === "json") {
    stdout = JSON.stringify(report, null, 2) + "\n";
  } else if (format === "sarif") {
    stdout = JSON.stringify(toSarif(report, version), null, 2) + "\n";
  } else {
    const lines: string[] = [];
    for (const r of results) {
      for (const d of r.diagnostics) {
        if (quiet && d.severity !== "error") continue;
        lines.push(
          `${r.file}:${d.line}:${d.column}: ${d.severity} [${d.code}] (${d.certainty}): ${d.message}`
        );
      }
    }
    stdout = lines.length > 0 ? lines.join("\n") + "\n" : "";
  }

  if (strict && incomplete) {
    return {
      exitCode: 2,
      stdout,
      stderr: `Strict mode failed due to incomplete analysis: ${incompleteReasons.join("; ")}\n`,
    };
  }

  const exitCode = maxRank >= THRESHOLD_RANK[failOn] ? 1 : 0;
  return { exitCode, stdout, stderr: "" };
}

if (require.main === module) {
  const res = runCli(process.argv.slice(2));
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exit(res.exitCode);
}
