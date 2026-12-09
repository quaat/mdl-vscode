import * as fs from "node:fs";
import * as path from "node:path";
import {
  aggregateTestSuite,
  buildNativeTestPlan,
  detectExecutionModeFromFirstLine,
  discoverNativeTestsRuntime,
  discoverTestsStaticDetailed,
  executeNativeTestPlan,
  MdlRuntimeRunner,
  NATIVE_TEST_PROTOCOL_VERSION,
  NativeDiscoveryResult,
  NativeTestOutcome,
  NativeTestSuiteResult,
  parseTestMarkers,
  probeRuntime,
  RuntimeConfig,
  summarizeNativeOutcomes,
} from "@mdl-tools/runtime";
import {
  compileGlob,
  DEFAULT_PROJECT_CONFIG,
  MdlProjectConfig,
  TestFrameworkMode,
  validateProjectConfig,
} from "@mdl-tools/workspace";
import { formatConsoleReport, formatJsonReport, formatJunitReport } from "./reporters";

declare const __MDL_TEST_VERSION__: string | undefined;
const CLI_VERSION = typeof __MDL_TEST_VERSION__ === "string" ? __MDL_TEST_VERSION__ : "0.7.1";

export type ReporterKind = "console" | "json" | "junit";
export type ListMode = "static" | "runtime";

export interface ParsedCliOptions {
  help: boolean;
  version: boolean;
  list: boolean;
  listMode: ListMode;
  framework?: "native" | "legacy";
  files: string[];
  names: string[];
  excludes: string[];
  filter?: string;
  reporter: ReporterKind;
  output?: string;
  racketPath?: string;
  mdlRacketPath?: string;
  initTimeoutMs?: number;
  testTimeoutMs?: number;
  overallTimeoutMs?: number;
  allowEmpty: boolean;
  strictSkipped: boolean;
  workspaceDir: string;
}

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const DEFAULT_IO: CliIo = {
  stdout: (t) => process.stdout.write(t),
  stderr: (t) => process.stderr.write(t),
};

export function formatHelpText(): string {
  return [
    "mdl-test — Standalone test runner for MDL-Racket and historical MDL",
    "",
    "Usage:",
    "  mdl-test [options] [workspaceDir]",
    "",
    "Options:",
    "  --help                    Show this help message",
    "  --version                 Show CLI version",
    "  --list                    Discover tests without executing test bodies",
    "  --list-mode <mode>        Discovery mode for --list: static (default, no Racket) | runtime (executes file init)",
    "  --framework <mode>        Test framework: native | legacy (overrides mdl.project.json testFramework)",
    "  --file <path>             Specific test file (repeatable, relative to workspaceDir)",
    "  --name <testName>         Select specific registered test name (repeatable)",
    "  --exclude <testName>      Exclude test name (repeatable)",
    "  --filter <substring>      Case-insensitive substring filter on test name",
    "  --reporter <kind>         Output reporter: console (default) | json | junit",
    "  --output <path>           Write report to file instead of stdout",
    "  --racket <path>           Path to Racket executable",
    "  --mdl-racket <path>       Path to local mdl-racket checkout (-S)",
    "  --init-timeout <ms>       Timeout for file initialization/registration",
    "  --test-timeout <ms>       Timeout for selected test execution after testStarted",
    "  --timeout <ms>            Overall subprocess lifecycle timeout",
    "  --allow-empty             Allow empty/no-tests suites to exit 0",
    "  --strict-skipped          Exit 1 if all tests are skipped",
    "",
    "Exit codes (ADR-0034):",
    "  0  All selected tests passed (or all skipped under default policy)",
    "  1  Test failure, runtime error, timeout, missing test, or empty suite",
    "  2  Invalid CLI arguments or invalid mdl.project.json",
    "  3  Missing/incompatible runtime, I/O error, cancellation, or protocol failure",
    "",
  ].join("\n");
}

function parsePositiveInt(raw: string, flag: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`Invalid positive integer for ${flag}: '${raw}'.`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`Value out of range for ${flag}: '${raw}'.`);
  }
  return n;
}

export function parseCliArgs(argv: string[]): ParsedCliOptions {
  const opts: ParsedCliOptions = {
    help: false,
    version: false,
    list: false,
    listMode: "static",
    files: [],
    names: [],
    excludes: [],
    reporter: "console",
    allowEmpty: false,
    strictSkipped: false,
    workspaceDir: process.cwd(),
  };

  let positionalSet = false;
  const takeValue = (i: number, flag: string): { value: string; nextIndex: number } => {
    const eq = flag.indexOf("=");
    if (eq !== -1) {
      return { value: flag.slice(eq + 1), nextIndex: i };
    }
    if (i + 1 >= argv.length) {
      throw new Error(`Missing value for ${flag}.`);
    }
    return { value: argv[i + 1], nextIndex: i + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      continue;
    }
    if (arg === "--version" || arg === "-V") {
      opts.version = true;
      continue;
    }
    if (arg === "--list") {
      opts.list = true;
      continue;
    }
    if (arg === "--allow-empty") {
      opts.allowEmpty = true;
      continue;
    }
    if (arg === "--strict-skipped") {
      opts.strictSkipped = true;
      continue;
    }

    const [flagName] = arg.split("=");
    if (flagName === "--list-mode") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      if (value !== "static" && value !== "runtime") {
        throw new Error(`Invalid --list-mode '${value}' (expected 'static' or 'runtime').`);
      }
      opts.listMode = value;
      continue;
    }
    if (flagName === "--framework") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      if (value === "native" || value === "legacy" || value === "legacy-markers") {
        opts.framework = value === "legacy-markers" ? "legacy" : value;
      } else {
        throw new Error(`Invalid --framework '${value}' (expected 'native' or 'legacy').`);
      }
      continue;
    }
    if (flagName === "--file") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      if (!value) throw new Error("Empty value for --file.");
      opts.files.push(value);
      continue;
    }
    if (flagName === "--name") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      if (!value) throw new Error("Empty value for --name.");
      opts.names.push(value);
      continue;
    }
    if (flagName === "--exclude") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      if (!value) throw new Error("Empty value for --exclude.");
      opts.excludes.push(value);
      continue;
    }
    if (flagName === "--filter") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      opts.filter = value;
      continue;
    }
    if (flagName === "--reporter") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      if (value !== "console" && value !== "json" && value !== "junit") {
        throw new Error(`Invalid --reporter '${value}' (expected console, json, or junit).`);
      }
      opts.reporter = value;
      continue;
    }
    if (flagName === "--output") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      if (!value) throw new Error("Empty value for --output.");
      opts.output = value;
      continue;
    }
    if (flagName === "--racket") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      if (!value) throw new Error("Empty value for --racket.");
      opts.racketPath = value;
      continue;
    }
    if (flagName === "--mdl-racket") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      if (!value) throw new Error("Empty value for --mdl-racket.");
      opts.mdlRacketPath = value;
      continue;
    }
    if (flagName === "--init-timeout") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      opts.initTimeoutMs = parsePositiveInt(value, "--init-timeout");
      continue;
    }
    if (flagName === "--test-timeout") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      opts.testTimeoutMs = parsePositiveInt(value, "--test-timeout");
      continue;
    }
    if (flagName === "--timeout") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      opts.overallTimeoutMs = parsePositiveInt(value, "--timeout");
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (positionalSet) {
      throw new Error(`Unexpected extra positional argument: ${arg}`);
    }
    positionalSet = true;
    opts.workspaceDir = path.resolve(arg);
  }

  return opts;
}

function resolveContainedFile(workspaceRoot: string, filePath: string): string {
  const realRoot = fs.realpathSync(workspaceRoot);
  const abs = path.resolve(realRoot, filePath);
  const realTarget = fs.realpathSync(abs);
  const rel = path.relative(realRoot, realTarget);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Test file '${filePath}' resolves outside workspace root '${realRoot}'.`);
  }
  if (!fs.statSync(realTarget).isFile()) {
    throw new Error(`Test path '${filePath}' is not a regular file.`);
  }
  return realTarget;
}

function writeReportOutput(outputPath: string | undefined, content: string, io: CliIo): boolean {
  if (!outputPath) {
    io.stdout(content);
    return true;
  }
  try {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.writeFileSync(outputPath, content, "utf8");
    return true;
  } catch (err) {
    io.stderr(`Failed to write report to '${outputPath}': ${err instanceof Error ? err.message : String(err)}\n`);
    return false;
  }
}

function discoverTestFiles(
  workspaceRoot: string,
  config: MdlProjectConfig,
  explicitFiles: string[]
): { files: string[]; truncated: boolean } {
  const realRoot = fs.realpathSync(workspaceRoot);
  if (explicitFiles.length > 0) {
    const resolved: string[] = [];
    const seen = new Set<string>();
    for (const f of explicitFiles) {
      const c = resolveContainedFile(realRoot, f);
      if (!seen.has(c)) {
        seen.add(c);
        resolved.push(c);
      }
    }
    return { files: resolved, truncated: false };
  }

  const maxFiles = config.limits.maxFiles ?? 500;
  const includeGlobs = config.include.map((p) => compileGlob(p));
  const excludeGlobs = config.exclude.map((p) => compileGlob(p));
  const testPattern = config.execution?.testPattern
    ? [compileGlob(config.execution.testPattern)]
    : [compileGlob("**/*test*.mdl"), compileGlob("**/*test*.mud")];

  const found: string[] = [];
  let truncated = false;
  const stack: string[] = [realRoot];

  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(realRoot, full).replace(/\\/g, "/");
      if (excludeGlobs.some((fn) => fn(rel) || fn(rel + "/"))) {
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        if (!includeGlobs.some((fn) => fn(rel))) continue;
        if (!testPattern.some((fn) => fn(rel))) continue;
        if (found.length >= maxFiles) {
          truncated = true;
          break;
        }
        found.push(full);
      }
    }
    if (truncated) break;
  }

  found.sort((a, b) => a.localeCompare(b));
  return { files: found, truncated };
}

export function computeExitCode(
  result: NativeTestSuiteResult,
  options: { allowEmpty?: boolean; strictSkipped?: boolean } = {}
): number {
  const s = result.summary;
  // Precedence: 2 (config/args handled before) > 3 (infra/cancel) > 1 (fail/error/timeout/missing/empty) > 0
  if (
    result.abortedByCancellation ||
    result.abortedByInfrastructure ||
    s.cancelled > 0 ||
    s.infrastructureFailures > 0
  ) {
    return 3;
  }
  if (s.total === 0) {
    return options.allowEmpty ? 0 : 1;
  }
  if (s.failed > 0 || s.errors > 0 || s.timeouts > 0 || s.missing > 0 || s.stale > 0) {
    return 1;
  }
  if (s.skipped === s.total && options.strictSkipped) {
    return 1;
  }
  return 0;
}

export async function runCli(argv: string[], io: CliIo = DEFAULT_IO): Promise<number> {
  let opts: ParsedCliOptions;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  if (opts.help) {
    io.stdout(formatHelpText());
    return 0;
  }
  if (opts.version) {
    io.stdout(`${CLI_VERSION}\n`);
    return 0;
  }

  let realRoot: string;
  try {
    const st = fs.statSync(opts.workspaceDir);
    if (!st.isDirectory()) {
      io.stderr(`Error: Workspace path '${opts.workspaceDir}' is not a directory.\n`);
      return 2;
    }
    realRoot = fs.realpathSync(opts.workspaceDir);
  } catch (err) {
    io.stderr(`Error: Invalid workspace directory '${opts.workspaceDir}': ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  // Load and strictly validate mdl.project.json if present
  let projectConfig: MdlProjectConfig = { ...DEFAULT_PROJECT_CONFIG };
  const projectConfigPath = path.join(realRoot, "mdl.project.json");
  if (fs.existsSync(projectConfigPath)) {
    try {
      const rawText = fs.readFileSync(projectConfigPath, "utf8");
      const rawJson: unknown = JSON.parse(rawText);
      const parsed = validateProjectConfig(rawJson);
      if (!parsed.valid) {
        io.stderr(`Invalid mdl.project.json:\n  - ${parsed.errors.join("\n  - ")}\n`);
        return 2;
      }
      projectConfig = parsed.config;
    } catch (err) {
      io.stderr(`Failed to read mdl.project.json: ${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }
  }

  const effectiveFrameworkMode: TestFrameworkMode =
    opts.framework === "native"
      ? "native"
      : opts.framework === "legacy"
        ? "legacy-markers"
        : projectConfig.testFramework ?? "legacy-markers";

  let testFiles: string[];
  let filesTruncated = false;
  try {
    const disc = discoverTestFiles(realRoot, projectConfig, opts.files);
    testFiles = disc.files;
    filesTruncated = disc.truncated;
  } catch (err) {
    io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  const runtimeConfig: RuntimeConfig = {
    ...(opts.racketPath ? { racketPath: opts.racketPath } : {}),
    ...(opts.mdlRacketPath ? { mdlRacketPath: opts.mdlRacketPath } : {}),
    ...(projectConfig.execution?.env ? { env: projectConfig.execution.env } : {}),
  };

  if (opts.list) {
    if (opts.listMode === "static") {
      const listItems: Array<{ file: string; name: string; kind: string; line: number; column: number }> = [];
      for (const f of testFiles) {
        try {
          const text = fs.readFileSync(f, "utf8");
          const res = discoverTestsStaticDetailed(text, f);
          const rel = path.relative(realRoot, f) || path.basename(f);
          for (const t of res.tests) {
            listItems.push({ file: rel, name: t.name, kind: t.kind, line: t.line, column: t.column });
          }
        } catch (err) {
          io.stderr(`Failed to read '${f}': ${err instanceof Error ? err.message : String(err)}\n`);
          return 3;
        }
      }
      const outStr =
        opts.reporter === "json"
          ? JSON.stringify(
              {
                schemaVersion: 1,
                listMode: "static",
                framework: effectiveFrameworkMode,
                filesTruncated,
                tests: listItems,
              },
              null,
              2
            ) + "\n"
          : (() => {
              const lines = listItems.map((t) => `${t.file}:${t.line}:${t.column}  ${t.name} (${t.kind})`);
              return lines.length > 0 ? lines.join("\n") + "\n" : "No static test candidates found.\n";
            })();
      if (!writeReportOutput(opts.output, outStr, io)) return 3;
      return listItems.length === 0 && !opts.allowEmpty ? 1 : 0;
    }

    // --list --list-mode runtime (executes initialization via listTests)
    if (effectiveFrameworkMode !== "native") {
      io.stderr("Runtime inventory (--list-mode runtime) is only supported for --framework native.\n");
      return 2;
    }
    const probe = await probeRuntime(runtimeConfig);
    if (
      !probe.ok ||
      !probe.capabilities ||
      probe.capabilities.testSupported !== true ||
      (Array.isArray(probe.capabilities.testProtocolVersions) &&
        !probe.capabilities.testProtocolVersions.includes(NATIVE_TEST_PROTOCOL_VERSION))
    ) {
      io.stderr(
        `Runtime error: ${probe.ok ? `MDL-Racket runtime lacks compatible native testing support (protocol ${NATIVE_TEST_PROTOCOL_VERSION}).` : probe.message}\n`
      );
      return 3;
    }
    const runtimeItems: Array<{ file: string; name: string; registrationIndex: number }> = [];
    for (const f of testFiles) {
      const disc = await discoverNativeTestsRuntime({
        workspaceRoot: realRoot,
        entryFile: f,
        runtime: runtimeConfig,
        timeouts: {
          initTimeoutMs: opts.initTimeoutMs,
          testTimeoutMs: opts.testTimeoutMs,
          overallTimeoutMs: opts.overallTimeoutMs,
        },
      });
      if (disc.error) {
        io.stderr(`Discovery failed for '${disc.relativeFile}': ${disc.error.message}\n`);
        return disc.error.status === "infrastructure-failure" ? 3 : 1;
      }
      for (const t of disc.tests) {
        runtimeItems.push({
          file: disc.relativeFile,
          name: t.identity.testName,
          registrationIndex: t.registrationIndex,
        });
      }
    }
    const outStr =
      opts.reporter === "json"
        ? JSON.stringify(
            {
              schemaVersion: 1,
              listMode: "runtime",
              framework: "native",
              filesTruncated,
              tests: runtimeItems,
            },
            null,
            2
          ) + "\n"
        : (() => {
            const lines = runtimeItems.map((t) => `${t.file}  [${t.registrationIndex}] ${t.name}`);
            return lines.length > 0 ? lines.join("\n") + "\n" : "No registered tests found.\n";
          })();
    if (!writeReportOutput(opts.output, outStr, io)) return 3;
    return runtimeItems.length === 0 && !opts.allowEmpty ? 1 : 0;
  }

  // Execution path
  let suiteResult: NativeTestSuiteResult;
  if (effectiveFrameworkMode === "native") {
    const probe = await probeRuntime(runtimeConfig);
    if (
      !probe.ok ||
      !probe.capabilities ||
      probe.capabilities.testSupported !== true ||
      (Array.isArray(probe.capabilities.testProtocolVersions) &&
        !probe.capabilities.testProtocolVersions.includes(NATIVE_TEST_PROTOCOL_VERSION))
    ) {
      io.stderr(
        `Runtime error: ${probe.ok ? `MDL-Racket runtime lacks compatible native testing support (protocol ${NATIVE_TEST_PROTOCOL_VERSION}).` : probe.message}\n`
      );
      return 3;
    }

    const discoveries: NativeDiscoveryResult[] = [];
    const discoveryErrors: NativeTestOutcome[] = [];
    for (const f of testFiles) {
      const disc = await discoverNativeTestsRuntime({
        workspaceRoot: realRoot,
        entryFile: f,
        runtime: runtimeConfig,
        timeouts: {
          initTimeoutMs: opts.initTimeoutMs,
          testTimeoutMs: opts.testTimeoutMs,
          overallTimeoutMs: opts.overallTimeoutMs,
        },
      });
      if (disc.error) {
        discoveryErrors.push({
          identity: {
            workspaceRoot: realRoot,
            canonicalFile: disc.file,
            relativeFile: disc.relativeFile,
            testName: `<init:${disc.relativeFile}>`,
          },
          status: disc.error.status,
          durationMs: 0,
          initDurationMs: disc.initDurationMs,
          message: disc.error.message,
          source: disc.error.source,
          stdout: "",
          stderr: "",
          outputTruncated: false,
        });
      } else {
        discoveries.push(disc);
      }
    }

    const plan = buildNativeTestPlan(discoveries, {
      workspaceRoot: realRoot,
      names: opts.names,
      excludeNames: opts.excludes,
      filter: opts.filter,
    });

    suiteResult = await executeNativeTestPlan(plan, {
      runtime: runtimeConfig,
      capabilities: probe.capabilities,
      timeouts: {
        initTimeoutMs: opts.initTimeoutMs,
        testTimeoutMs: opts.testTimeoutMs,
        overallTimeoutMs: opts.overallTimeoutMs,
      },
    });
    if (discoveryErrors.length > 0) {
      suiteResult.outcomes = [...discoveryErrors, ...suiteResult.outcomes];
      suiteResult.summary = summarizeNativeOutcomes(suiteResult.outcomes, suiteResult.summary.durationMs);
    }
  } else {
    // Legacy marker-based execution (whole-file semantics)
    const probe = await probeRuntime(runtimeConfig);
    if (!probe.ok || !probe.capabilities) {
      io.stderr(`Runtime error: ${probe.message}\n`);
      return 3;
    }
    const runner = new MdlRuntimeRunner();
    const outcomes: NativeTestOutcome[] = [];
    const suiteStart = Date.now();
    const includeSet = opts.names.length > 0 ? new Set(opts.names) : undefined;
    const excludeSet = new Set(opts.excludes);
    const filterLower = opts.filter?.toLowerCase();

    for (const f of testFiles) {
      const rel = path.relative(realRoot, f) || path.basename(f);
      let text: string;
      try {
        text = fs.readFileSync(f, "utf8");
      } catch (err) {
        io.stderr(`Failed to read '${f}': ${err instanceof Error ? err.message : String(err)}\n`);
        return 3;
      }
      const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
      const mode = detectExecutionModeFromFirstLine(firstLine);
      const staticDisc = discoverTestsStaticDetailed(text, f);
      const selectedNames = staticDisc.tests
        .map((t) => t.name)
        .filter((n) => (!includeSet || includeSet.has(n)) && !excludeSet.has(n) && (!filterLower || n.toLowerCase().includes(filterLower)));
      if (selectedNames.length === 0 && staticDisc.tests.length > 0 && (includeSet || excludeSet.size > 0 || filterLower)) {
        continue;
      }
      const session = runner.start({
        entryFile: f,
        workingDirectory: realRoot,
        mode,
        runtime: runtimeConfig,
        timeoutMs: opts.overallTimeoutMs ?? 30_000,
      });
      session.endStdin();
      const execOutcome = await session.done;
      const parsed = parseTestMarkers(execOutcome.stdout);
      const agg = aggregateTestSuite(selectedNames, execOutcome, parsed);

      if (agg.cases.length === 0) {
        outcomes.push({
          identity: { workspaceRoot: realRoot, canonicalFile: f, relativeFile: rel, testName: `<file:${rel}>` },
          status:
            agg.status === "passed"
              ? "passed"
              : agg.status === "timeout"
                ? "timeout"
                : agg.status === "cancelled"
                  ? "cancelled"
                  : agg.status === "infrastructure-failure"
                    ? "infrastructure-failure"
                    : "failed",
          durationMs: execOutcome.durationMs,
          initDurationMs: 0,
          message: execOutcome.errorMessage ?? `Legacy suite status: ${agg.status}`,
          source: { file: f },
          stdout: execOutcome.stdout,
          stderr: execOutcome.stderr,
          outputTruncated: execOutcome.outputTruncated,
        });
      } else {
        for (const c of agg.cases) {
          if (includeSet && !includeSet.has(c.name)) continue;
          if (excludeSet.has(c.name)) continue;
          if (filterLower && !c.name.toLowerCase().includes(filterLower)) continue;
          outcomes.push({
            identity: { workspaceRoot: realRoot, canonicalFile: f, relativeFile: rel, testName: c.name },
            status: c.status,
            durationMs: execOutcome.durationMs,
            initDurationMs: 0,
            message: c.message,
            source: { file: f },
            stdout: execOutcome.stdout,
            stderr: execOutcome.stderr,
            outputTruncated: execOutcome.outputTruncated,
          });
        }
      }
    }

    suiteResult = {
      planId: `legacy-${Date.now()}`,
      workspaceRoot: realRoot,
      protocolVersion: NATIVE_TEST_PROTOCOL_VERSION,
      runtime: probe.capabilities,
      outcomes,
      summary: summarizeNativeOutcomes(outcomes, Date.now() - suiteStart),
      abortedByCancellation: outcomes.some((o) => o.status === "cancelled"),
      abortedByInfrastructure: outcomes.some((o) => o.status === "infrastructure-failure"),
    };
  }

  const exitCode = computeExitCode(suiteResult, {
    allowEmpty: opts.allowEmpty,
    strictSkipped: opts.strictSkipped,
  });

  let formatted: string;
  if (opts.reporter === "json") {
    formatted = formatJsonReport(suiteResult, effectiveFrameworkMode, exitCode);
  } else if (opts.reporter === "junit") {
    formatted = formatJunitReport(suiteResult, effectiveFrameworkMode);
  } else {
    formatted = formatConsoleReport(suiteResult, effectiveFrameworkMode);
  }

  if (!writeReportOutput(opts.output, formatted, io)) {
    return 3;
  }

  return exitCode;
}

if (require.main === module) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 3;
    });
}
