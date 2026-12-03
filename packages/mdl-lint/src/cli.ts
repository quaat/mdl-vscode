import * as fs from "node:fs";
import * as path from "node:path";
import {
  AnalysisConfig,
  AnalysisDiagnostic,
  AnalysisProfile,
  analyzeDocument,
  DEFAULT_ANALYSIS_CONFIG,
  RuleSeverity,
  validateConfig,
} from "@mdl-tools/analysis";
import { loadRegistry } from "@mdl-tools/registry";
import { DEFAULT_MAX_FILE_SIZE, HARD_MAX_FILE_SIZE } from "@mdl-tools/syntax";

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
  summary: {
    files: number;
    error: number;
    warning: number;
    info: number;
  };
  results: FileLintResult[];
}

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

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/\\/g, "/")
    .replace(/[.+^${}()|[\]]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, ".*");
  return new RegExp(`(?:^|/)${escaped}$`);
}

function collectFiles(
  targets: string[],
  includeGlobs: string[],
  excludeGlobs: string[]
): { files: string[]; errors: string[] } {
  const includeRes = includeGlobs.map(globToRegex);
  const excludeRes = excludeGlobs.map(globToRegex);
  const files = new Set<string>();
  const errors: string[] = [];

  const matchesFilters = (relPath: string, isExplicitFile: boolean): boolean => {
    const norm = relPath.replace(/\\/g, "/");
    if (excludeRes.some((r) => r.test(norm))) return false;
    if (includeRes.length > 0) return includeRes.some((r) => r.test(norm));
    if (isExplicitFile) return true;
    const lower = norm.toLowerCase();
    return lower.endsWith(".mdl") || lower.endsWith(".mud");
  };

  for (const target of targets) {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(target);
    } catch {
      errors.push(`Path not found: ${target}`);
      continue;
    }
    if (st.isSymbolicLink()) {
      // Security: never follow symlinks
      continue;
    }
    if (st.isFile()) {
      if (matchesFilters(target, true)) {
        files.add(path.resolve(target));
      }
      continue;
    }
    if (st.isDirectory()) {
      const stack = [path.resolve(target)];
      while (stack.length > 0) {
        const dir = stack.pop()!;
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
          if (est.isSymbolicLink()) continue;
          if (est.isDirectory()) {
            stack.push(full);
          } else if (est.isFile()) {
            const rel = path.relative(target, full);
            if (matchesFilters(rel, false)) {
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
  };
}

function toSarif(report: LintReport, version: string): unknown {
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "mdl-lint",
            version,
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
                  artifactLocation: { uri: r.file },
                  region: {
                    startLine: d.line,
                    startColumn: d.column,
                    endLine: d.endLine,
                    endColumn: d.endColumn,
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

export function runCli(argv: string[]): { exitCode: number; stdout: string; stderr: string } {
  let format: OutputFormat = "text";
  let failOn: FailThreshold = "error";
  let configPath: string | undefined;
  let profileOverride: AnalysisProfile | undefined;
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
          "  --profile <historical|mdl-racket>  Analysis profile\n" +
          "  --config <path>                    JSON config file\n" +
          "  --rule <ID>=<off|info|warning|error> Override rule severity\n" +
          "  --include <glob>                   Include glob\n" +
          "  --exclude <glob>                   Exclude glob\n" +
          "  --format <text|json|sarif>         Output format (default: text)\n" +
          "  --fail-on <error|warning|info|none> Exit 1 threshold (default: error)\n" +
          "Exit codes: 0=pass, 1=diagnostics>=threshold, 2=CLI/config error\n",
        stderr: "",
      };
    } else if (arg === "--version" || arg === "-v") {
      return { exitCode: 0, stdout: "0.2.0\n", stderr: "" };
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
      if (sev !== "off" && sev !== "info" && sev !== "warning" && sev !== "error") {
        return { exitCode: 2, stdout: "", stderr: `Invalid rule severity: ${sev}\n` };
      }
      ruleOverrides[id] = sev;
    } else if (arg === "--include" && i + 1 < argv.length) {
      includeGlobs.push(argv[++i]);
    } else if (arg === "--exclude" && i + 1 < argv.length) {
      excludeGlobs.push(argv[++i]);
    } else if (arg.startsWith("-")) {
      return { exitCode: 2, stdout: "", stderr: `Unknown option: ${arg}\n` };
    } else {
      targets.push(arg);
    }
  }

  if (targets.length === 0) {
    return { exitCode: 2, stdout: "", stderr: "No input files or directories specified.\n" };
  }

  let config: AnalysisConfig = {
    profile: DEFAULT_ANALYSIS_CONFIG.profile,
    rules: { ...DEFAULT_ANALYSIS_CONFIG.rules },
    styleRules: { ...DEFAULT_ANALYSIS_CONFIG.styleRules },
  };

  if (configPath) {
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(fs.readFileSync(configPath, "utf8"));
    } catch (err) {
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Failed to read JSON config '${configPath}': ${(err as Error).message}\n`,
      };
    }
    const validated = validateConfig(rawJson);
    if (!validated.valid) {
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Invalid config '${configPath}': ${validated.errors.join("; ")}\n`,
      };
    }
    config = validated.config;
  }

  if (profileOverride) config.profile = profileOverride;
  for (const [id, sev] of Object.entries(ruleOverrides)) {
    if (id.startsWith("MDL-STY-")) config.styleRules[id] = sev;
    else config.rules[id] = sev;
  }

  const collected = collectFiles(targets, includeGlobs, excludeGlobs);
  if (collected.errors.length > 0) {
    return { exitCode: 2, stdout: "", stderr: collected.errors.join("\n") + "\n" };
  }

  const registry = loadRegistry();
  const results: FileLintResult[] = [];
  const summary = { files: collected.files.length, error: 0, warning: 0, info: 0 };
  let maxRank = 0;
  const maxBytesLimit = Math.min(
    config.maxFileSize ?? DEFAULT_MAX_FILE_SIZE,
    HARD_MAX_FILE_SIZE
  );

  for (const file of collected.files) {
    const relFile = path.relative(process.cwd(), file).replace(/\\/g, "/") || file;
    let fileSize = 0;
    try {
      fileSize = fs.lstatSync(file).size;
    } catch (err) {
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Failed to stat '${file}': ${(err as Error).message}\n`,
      };
    }

    let diags: CliDiagnostic[];
    if (fileSize > maxBytesLimit) {
      summary.warning += 1;
      maxRank = Math.max(maxRank, SEVERITY_RANK.warning);
      diags = [
        {
          code: "MDL-LIM-001",
          message: `File size ${fileSize} bytes exceeds limit of ${maxBytesLimit}`,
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
      const text = fs.readFileSync(file, "utf8");
      const analysis = analyzeDocument(text, config, registry);
      diags = analysis.diagnostics
        .map((d) => {
          const s = analysis.lineIndex.positionAt(d.start);
          const e = analysis.lineIndex.positionAt(d.end);
          summary[d.severity] += 1;
          maxRank = Math.max(maxRank, SEVERITY_RANK[d.severity]);
          return {
            ...d,
            line: s.line + 1,
            column: s.character + 1,
            endLine: e.line + 1,
            endColumn: e.character + 1,
          };
        })
        .sort((a, b) => a.start - b.start || a.end - b.end || a.code.localeCompare(b.code));
    }

    results.push({
      file: relFile,
      diagnostics: diags,
    });
  }

  const report: LintReport = {
    version: 1,
    profile: config.profile,
    summary,
    results,
  };

  let stdout = "";
  if (format === "json") {
    stdout = JSON.stringify(report, null, 2) + "\n";
  } else if (format === "sarif") {
    stdout = JSON.stringify(toSarif(report, "0.2.0"), null, 2) + "\n";
  } else {
    const lines: string[] = [];
    for (const r of results) {
      for (const d of r.diagnostics) {
        lines.push(
          `${r.file}:${d.line}:${d.column}: ${d.severity} [${d.code}] (${d.certainty}): ${d.message}`
        );
      }
    }
    stdout = lines.length > 0 ? lines.join("\n") + "\n" : "";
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
