import * as fs from "node:fs";
import * as path from "node:path";
import {
  listProjectTests,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  NativeTestSuiteResult,
  runProjectTests,
  RuntimeConfig,
  TestConfigurationError,
  validateTimeoutMs,
} from "@mdl-tools/runtime";
import { formatConsoleReport, formatJsonReportSafe, formatJunitReport, MAX_SERIALIZED_REPORT_BYTES } from "./reporters";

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
  suiteTimeoutMs?: number;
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
    `  --init-timeout <ms>       Timeout for file initialization/registration (${MIN_TIMEOUT_MS}..${MAX_TIMEOUT_MS})`,
    `  --test-timeout <ms>       Timeout for selected test execution after testStarted (${MIN_TIMEOUT_MS}..${MAX_TIMEOUT_MS})`,
    `  --timeout <ms>            Overall per-subprocess lifecycle timeout (${MIN_TIMEOUT_MS}..${MAX_TIMEOUT_MS})`,
    `  --suite-timeout <ms>      Suite-wide deadline across all discovery/execution (${MIN_TIMEOUT_MS}..${MAX_TIMEOUT_MS})`,
    "  --allow-empty             Allow empty/no-tests suites to exit 0 (never overrides incomplete discovery)",
    "  --strict-skipped          Exit 1 if all tests are skipped",
    "",
    "Exit codes (ADR-0034):",
    "  0  All selected tests passed (or all skipped under default policy)",
    "  1  Test failure, runtime error, timeout, missing test, truncated/incomplete discovery, or empty suite",
    "  2  Invalid CLI arguments or invalid mdl.project.json",
    "  3  Missing/incompatible runtime, I/O error, cancellation, or protocol failure",
    "",
  ].join("\n");
}

function parseBoundedTimeout(raw: string, flag: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`Invalid positive integer for ${flag}: '${raw}'.`);
  }
  const n = Number(raw);
  return validateTimeoutMs(n, n, flag);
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
      opts.initTimeoutMs = parseBoundedTimeout(value, "--init-timeout");
      continue;
    }
    if (flagName === "--test-timeout") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      opts.testTimeoutMs = parseBoundedTimeout(value, "--test-timeout");
      continue;
    }
    if (flagName === "--timeout") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      opts.overallTimeoutMs = parseBoundedTimeout(value, "--timeout");
      continue;
    }
    if (flagName === "--suite-timeout") {
      const { value, nextIndex } = takeValue(i, arg);
      i = nextIndex;
      opts.suiteTimeoutMs = parseBoundedTimeout(value, "--suite-timeout");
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

function formatBoundedListJson(payload: Record<string, unknown>): { ok: true; text: string } | { ok: false; text: string } {
  const pretty = JSON.stringify(payload, null, 2) + "\n";
  if (Buffer.byteLength(pretty, "utf8") <= MAX_SERIALIZED_REPORT_BYTES) {
    return { ok: true, text: pretty };
  }
  const compact = JSON.stringify(payload) + "\n";
  if (Buffer.byteLength(compact, "utf8") <= MAX_SERIALIZED_REPORT_BYTES) {
    return { ok: true, text: compact };
  }
  return {
    ok: false,
    text:
      JSON.stringify({
        schemaVersion: 1,
        listMode: payload.listMode,
        reportError: {
          code: "REPORT_SIZE_LIMIT_EXCEEDED",
          message: `Serialized list output exceeds ${MAX_SERIALIZED_REPORT_BYTES} byte limit.`,
          maxBytes: MAX_SERIALIZED_REPORT_BYTES,
        },
        exitCode: 3,
      }) + "\n",
  };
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

export function computeExitCode(
  result: NativeTestSuiteResult,
  options: { allowEmpty?: boolean; strictSkipped?: boolean } = {}
): number {
  const s = result.summary;
  const c = result.completeness;
  // Precedence: 2 (config/args handled before) > 3 (infra/cancel/I/O) > 1 (fail/error/timeout/missing/incomplete/empty) > 0
  if (
    result.abortedByCancellation ||
    result.abortedByInfrastructure ||
    c?.cancelled ||
    (c && (c.unreadablePaths.length > 0 || c.encodingErrors.length > 0)) ||
    s.cancelled > 0 ||
    s.infrastructureFailures > 0
  ) {
    return 3;
  }
  if (c && !c.complete) {
    return 1;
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

export async function runCli(
  argv: string[],
  io: CliIo = DEFAULT_IO,
  externalSignal?: AbortSignal
): Promise<number> {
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

  const abortController = new AbortController();
  const onExternalAbort = (): void => {
    abortController.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) abortController.abort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const onSignal = (): void => {
    abortController.abort();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const runtimeConfig: RuntimeConfig = {
    ...(opts.racketPath ? { racketPath: opts.racketPath } : {}),
    ...(opts.mdlRacketPath ? { mdlRacketPath: opts.mdlRacketPath } : {}),
  };

  try {
    if (opts.list) {
      let listRes;
      try {
        listRes = await listProjectTests({
          workspaceDir: opts.workspaceDir,
          listMode: opts.listMode,
          framework:
            opts.framework === "native"
              ? "native"
              : opts.framework === "legacy"
                ? "legacy-markers"
                : undefined,
          files: opts.files,
          runtime: runtimeConfig,
          timeouts: {
            initTimeoutMs: opts.initTimeoutMs,
            testTimeoutMs: opts.testTimeoutMs,
            overallTimeoutMs: opts.overallTimeoutMs,
            suiteTimeoutMs: opts.suiteTimeoutMs,
          },
          signal: abortController.signal,
        });
      } catch (err) {
        if (err instanceof TestConfigurationError) {
          io.stderr(`Error: ${err.message}\n`);
          return 2;
        }
        throw err;
      }

      if (listRes.error) {
        io.stderr(`${listRes.error.message}\n`);
        if (
          listRes.completeness.cancelled ||
          listRes.completeness.unreadablePaths.length > 0 ||
          listRes.completeness.encodingErrors.length > 0
        ) {
          return 3;
        }
        return listRes.error.status === "cancelled" || listRes.error.status === "infrastructure-failure"
          ? 3
          : 1;
      }

      const c = listRes.completeness;
      if (listRes.listMode === "static") {
        const listItems = listRes.staticItems ?? [];
        let listOverflow = false;
        const outStr =
          opts.reporter === "json"
            ? (() => {
                const bounded = formatBoundedListJson({
                  schemaVersion: 1,
                  listMode: "static",
                  framework: listRes.framework,
                  filesTruncated: c.filesTruncated,
                  completeness: c,
                  tests: listItems.map((t) => ({
                    file: t.file,
                    name: t.name,
                    kind: t.kind,
                    line: t.line,
                    column: t.column,
                  })),
                });
                listOverflow = !bounded.ok;
                return bounded.text;
              })()
            : (() => {
                const lines = listItems.map((t) => `${t.file}:${t.line}:${t.column}  ${t.name} (${t.kind})`);
                return lines.length > 0 ? lines.join("\n") + "\n" : "No static test candidates found.\n";
              })();
        if (!writeReportOutput(opts.output, outStr, io) || listOverflow) return 3;
        if (c.cancelled || c.unreadablePaths.length > 0 || c.encodingErrors.length > 0) return 3;
        if (!c.complete) return 1;
        return listItems.length === 0 && !opts.allowEmpty ? 1 : 0;
      }

      const runtimeItems = listRes.runtimeItems ?? [];
      let listOverflow = false;
      const outStr =
        opts.reporter === "json"
          ? (() => {
              const bounded = formatBoundedListJson({
                schemaVersion: 1,
                listMode: "runtime",
                framework: "native",
                filesTruncated: c.filesTruncated,
                completeness: c,
                tests: runtimeItems.map((t) => ({
                  file: t.file,
                  name: t.name,
                  registrationIndex: t.registrationIndex,
                })),
              });
              listOverflow = !bounded.ok;
              return bounded.text;
            })()
          : (() => {
              const lines = runtimeItems.map((t) => `${t.file}  [${t.registrationIndex}] ${t.name}`);
              return lines.length > 0 ? lines.join("\n") + "\n" : "No registered tests found.\n";
            })();
      if (!writeReportOutput(opts.output, outStr, io) || listOverflow) return 3;
      if (c.cancelled || c.unreadablePaths.length > 0 || c.encodingErrors.length > 0) return 3;
      if (!c.complete) return 1;
      return runtimeItems.length === 0 && !opts.allowEmpty ? 1 : 0;
    }

    let suiteResult: NativeTestSuiteResult;
    let frameworkMode: "native" | "legacy-markers";
    try {
      suiteResult = await runProjectTests({
        workspaceDir: opts.workspaceDir,
        framework:
          opts.framework === "native"
            ? "native"
            : opts.framework === "legacy"
              ? "legacy-markers"
              : undefined,
        files: opts.files,
        names: opts.names,
        excludeNames: opts.excludes,
        filter: opts.filter,
        runtime: runtimeConfig,
        timeouts: {
          initTimeoutMs: opts.initTimeoutMs,
          testTimeoutMs: opts.testTimeoutMs,
          overallTimeoutMs: opts.overallTimeoutMs,
          suiteTimeoutMs: opts.suiteTimeoutMs,
        },
        signal: abortController.signal,
      });
      frameworkMode = suiteResult.planId.startsWith("legacy-") ? "legacy-markers" : "native";
    } catch (err) {
      if (err instanceof TestConfigurationError) {
        io.stderr(`Error: ${err.message}\n`);
        return 2;
      }
      throw err;
    }

    let exitCode = computeExitCode(suiteResult, {
      allowEmpty: opts.allowEmpty,
      strictSkipped: opts.strictSkipped,
    });

    let formatted: string;
    if (opts.reporter === "json") {
      const jsonRes = formatJsonReportSafe(suiteResult, frameworkMode, exitCode);
      formatted = jsonRes.text;
      if (!jsonRes.ok) {
        exitCode = jsonRes.exitCode;
      }
    } else if (opts.reporter === "junit") {
      formatted = formatJunitReport(suiteResult, frameworkMode);
    } else {
      formatted = formatConsoleReport(suiteResult, frameworkMode);
    }

    if (!writeReportOutput(opts.output, formatted, io)) {
      return 3;
    }

    return exitCode;
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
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
