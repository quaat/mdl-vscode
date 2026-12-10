import * as path from "node:path";
import { HARD_MAX_FILE_SIZE } from "@mdl-tools/syntax";
import {
  canonicalizeRootPath,
  checkPathWithinRoot,
  compileGlob,
  DEFAULT_PROJECT_CONFIG,
  HARD_MAX_CONFIG_BYTES,
  HARD_MAX_DIR_ENTRIES,
  HARD_MAX_TRAVERSAL_DEPTH,
  MdlProjectConfig,
  readBoundedRegularFile,
  TestFrameworkMode,
  validateProjectConfig,
} from "@mdl-tools/workspace";
import * as fs from "node:fs";
import { probeRuntime } from "./discovery";
import {
  buildNativeTestPlan,
  clampTimeoutsToDeadline,
  createEmptyCompleteness,
  DEFAULT_MAX_SUITE_OUTPUT_BYTES,
  DiscoveryCompleteness,
  discoverNativeTestsRuntime,
  enforceAggregateOutcomeOutput,
  executeNativeTestPlan,
  finalizeCompleteness,
  HARD_MAX_SUITE_OUTPUT_BYTES,
  NativeDiscoveryResult,
  NativeTestIdentity,
  NativeTestOutcome,
  NativeTestPlanItem,
  NativeTestSuiteResult,
  summarizeNativeOutcomes,
} from "./nativeTestPlan";
import {
  createMonotonicDeadline,
  MonotonicSuiteDeadline,
  NATIVE_TEST_PROTOCOL_VERSION,
  NativeProtocolTimeouts,
  NativeTestOutcomeStatus,
  validateTimeoutMs,
} from "./nativeTestProtocol";
import {
  defaultProcessAdapter,
  MdlRuntimeRunner,
  resolveTrustedExecutable,
  sliceUtf8Safe,
} from "./runner";
import {
  aggregateTestSuite,
  discoverTestsStaticDetailed,
  MAX_STATIC_DISCOVERED_TESTS,
  parseTestMarkers,
} from "./testing";
import {
  detectExecutionModeFromFirstLine,
  ProcessAdapter,
  RuntimeCapabilities,
  RuntimeConfig,
} from "./types";

export const HARD_MAX_TEST_FILES = 5_000;
export const HARD_MAX_PLAN_ITEMS = 4_096;
export const MAX_LEGACY_CHILD_OUTPUT_BYTES = 4_096;

function capUtf8String(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return { text, truncated: false };
  return { text: sliceUtf8Safe(buf, maxBytes).toString("utf8"), truncated: true };
}

export interface TestDiscoveryLimits {
  maxFiles?: number;
  maxDirEntries?: number;
  maxDepth?: number;
  maxFileSizeBytes?: number;
  maxStaticTests?: number;
  maxPlanItems?: number;
  maxSuiteOutputBytes?: number;
}

export interface LoadedTestProject {
  workspaceRoot: string;
  rawWorkspaceRoot: string;
  config: MdlProjectConfig;
  framework: TestFrameworkMode;
  configPath?: string;
}

export interface DiscoveredTestFiles {
  files: string[];
  completeness: DiscoveryCompleteness;
}

export interface StaticTestListItem {
  file: string;
  canonicalFile: string;
  name: string;
  kind: string;
  line: number;
  column: number;
}

export interface RuntimeTestListItem {
  file: string;
  canonicalFile: string;
  name: string;
  registrationIndex: number;
}

export interface ProjectTestListResult {
  workspaceRoot: string;
  framework: TestFrameworkMode;
  listMode: "static" | "runtime";
  staticItems?: StaticTestListItem[];
  runtimeItems?: RuntimeTestListItem[];
  completeness: DiscoveryCompleteness;
  error?: {
    status: "invalid-config" | "infrastructure-failure" | "discovery-failure" | "cancelled" | "timeout";
    message: string;
  };
}

export interface RunProjectTestsOptions {
  workspaceDir: string;
  framework?: TestFrameworkMode;
  files?: string[];
  names?: string[];
  excludeNames?: string[];
  exactIdentities?: NativeTestIdentity[];
  excludeIdentities?: NativeTestIdentity[];
  filter?: string;
  runtime?: RuntimeConfig;
  timeouts?: NativeProtocolTimeouts;
  limits?: TestDiscoveryLimits;
  signal?: AbortSignal;
  onTestStart?: (item: NativeTestPlanItem) => void;
  onTestFinish?: (outcome: NativeTestOutcome) => void;
  onOutput?: (item: NativeTestPlanItem, stream: "stdout" | "stderr", text: string) => void;
}

export class TestConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TestConfigurationError";
  }
}

export function loadTestProject(
  workspaceDir: string,
  frameworkOverride?: TestFrameworkMode
): LoadedTestProject {
  const canonicalRoot = canonicalizeRootPath(workspaceDir);
  if (!canonicalRoot) {
    throw new TestConfigurationError(`Invalid workspace directory '${workspaceDir}'.`);
  }
  const rawWorkspaceRoot = path.resolve(workspaceDir);
  let projectConfig: MdlProjectConfig = { ...DEFAULT_PROJECT_CONFIG };
  let configPath: string | undefined;

  const candidateCfg = path.join(canonicalRoot, "mdl.project.json");
  const cfgCheck = checkPathWithinRoot(canonicalRoot, candidateCfg, rawWorkspaceRoot);
  if (!cfgCheck.ok) {
    throw new TestConfigurationError(`Unsafe mdl.project.json path: ${cfgCheck.reason}`);
  }
  if (cfgCheck.exists) {
    configPath = cfgCheck.canonicalPath;
    const readRes = readBoundedRegularFile(cfgCheck.canonicalPath, HARD_MAX_CONFIG_BYTES);
    if (!readRes.ok) {
      throw new TestConfigurationError(`Failed to read mdl.project.json: ${readRes.reason}`);
    }
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(readRes.text);
    } catch (err) {
      throw new TestConfigurationError(
        `Invalid JSON in mdl.project.json: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    const parsed = validateProjectConfig(rawJson);
    if (!parsed.valid) {
      throw new TestConfigurationError(`Invalid mdl.project.json:\n  - ${parsed.errors.join("\n  - ")}`);
    }
    projectConfig = parsed.config;
  }

  const framework: TestFrameworkMode =
    frameworkOverride ?? projectConfig.testFramework ?? "legacy-markers";

  return {
    workspaceRoot: canonicalRoot,
    rawWorkspaceRoot,
    config: projectConfig,
    framework,
    configPath,
  };
}

export function discoverProjectTestFiles(
  project: LoadedTestProject,
  explicitFiles: string[] = [],
  limits: TestDiscoveryLimits = {},
  signal?: AbortSignal
): DiscoveredTestFiles {
  const completeness = createEmptyCompleteness();
  const maxFileSize = Math.min(
    limits.maxFileSizeBytes ?? project.config.limits.maxFileSize ?? HARD_MAX_FILE_SIZE,
    HARD_MAX_FILE_SIZE
  );
  const maxFiles = Math.min(
    limits.maxFiles ?? project.config.limits.maxFiles ?? 500,
    HARD_MAX_TEST_FILES
  );
  const maxDirEntries = Math.min(
    limits.maxDirEntries ?? HARD_MAX_DIR_ENTRIES,
    HARD_MAX_DIR_ENTRIES
  );
  const maxDepth = Math.min(
    limits.maxDepth ?? HARD_MAX_TRAVERSAL_DEPTH,
    HARD_MAX_TRAVERSAL_DEPTH
  );

  if (signal?.aborted) {
    completeness.cancelled = true;
    return { files: [], completeness: finalizeCompleteness(completeness) };
  }

  if (explicitFiles.length > 0) {
    const resolved: string[] = [];
    const seen = new Set<string>();
    for (const f of explicitFiles) {
      if (signal?.aborted) {
        completeness.cancelled = true;
        break;
      }
      const candidate = path.resolve(project.workspaceRoot, f);
      const check = checkPathWithinRoot(project.workspaceRoot, candidate, project.rawWorkspaceRoot);
      if (!check.ok) {
        throw new TestConfigurationError(`Test file '${f}': ${check.reason}`);
      }
      if (!check.exists) {
        throw new TestConfigurationError(`Test file '${f}' does not exist.`);
      }
      const readRes = readBoundedRegularFile(check.canonicalPath, maxFileSize);
      if (!readRes.ok) {
        if (readRes.code === "invalid-utf8") {
          completeness.encodingErrors.push({ path: check.canonicalPath, reason: readRes.reason });
          continue;
        }
        if (readRes.code === "not-file" || readRes.code === "symlink") {
          throw new TestConfigurationError(`Test path '${f}': ${readRes.reason}`);
        }
        completeness.unreadablePaths.push({ path: check.canonicalPath, reason: readRes.reason });
        continue;
      }
      if (!seen.has(check.canonicalPath)) {
        seen.add(check.canonicalPath);
        resolved.push(check.canonicalPath);
      }
    }
    return { files: resolved, completeness: finalizeCompleteness(completeness) };
  }

  const includeGlobs = project.config.include.map((p) => compileGlob(p));
  const excludeGlobs = project.config.exclude.map((p) => compileGlob(p));
  const testPattern = project.config.execution?.testPattern
    ? [compileGlob(project.config.execution.testPattern)]
    : [compileGlob("**/*test*.mdl"), compileGlob("**/*test*.mud")];

  const found: string[] = [];
  let visitedEntries = 0;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: project.workspaceRoot, depth: 0 }];

  while (stack.length > 0) {
    if (signal?.aborted) {
      completeness.cancelled = true;
      break;
    }
    const { dir, depth } = stack.pop()!;
    if (depth > maxDepth) {
      completeness.dirTraversalTruncated = true;
      continue;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      completeness.unreadablePaths.push({
        path: dir,
        reason: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (signal?.aborted) {
        completeness.cancelled = true;
        break;
      }
      visitedEntries++;
      if (visitedEntries > maxDirEntries) {
        completeness.dirTraversalTruncated = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(project.workspaceRoot, full).replace(/\\/g, "/");
      if (excludeGlobs.some((fn) => fn(rel) || fn(rel + "/"))) {
        continue;
      }
      if (entry.isDirectory()) {
        if (depth + 1 > maxDepth) {
          completeness.dirTraversalTruncated = true;
          continue;
        }
        stack.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile()) {
        if (!includeGlobs.some((fn) => fn(rel))) continue;
        if (!testPattern.some((fn) => fn(rel))) continue;
        if (found.length >= maxFiles) {
          completeness.filesTruncated = true;
          break;
        }
        const readRes = readBoundedRegularFile(full, maxFileSize);
        if (!readRes.ok) {
          if (readRes.code === "invalid-utf8") {
            completeness.encodingErrors.push({ path: full, reason: readRes.reason });
          } else if (readRes.code !== "symlink") {
            completeness.unreadablePaths.push({ path: full, reason: readRes.reason });
          }
          continue;
        }
        found.push(full);
      }
    }
    if (completeness.filesTruncated || completeness.dirTraversalTruncated || completeness.cancelled) {
      break;
    }
  }

  found.sort((a, b) => a.localeCompare(b));
  return { files: found, completeness: finalizeCompleteness(completeness) };
}

export async function listProjectTests(
  options: {
    workspaceDir: string;
    listMode: "static" | "runtime";
    framework?: TestFrameworkMode;
    files?: string[];
    runtime?: RuntimeConfig;
    timeouts?: NativeProtocolTimeouts;
    limits?: TestDiscoveryLimits;
    signal?: AbortSignal;
  },
  adapter: ProcessAdapter = defaultProcessAdapter,
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
): Promise<ProjectTestListResult> {
  const project = loadTestProject(options.workspaceDir, options.framework);
  const discFiles = discoverProjectTestFiles(project, options.files ?? [], options.limits, options.signal);
  const completeness: DiscoveryCompleteness = { ...discFiles.completeness };

  if (options.listMode === "static") {
    const maxStatic = options.limits?.maxStaticTests ?? MAX_STATIC_DISCOVERED_TESTS;
    const maxFileSize = Math.min(
      options.limits?.maxFileSizeBytes ?? project.config.limits.maxFileSize ?? HARD_MAX_FILE_SIZE,
      HARD_MAX_FILE_SIZE
    );
    const items: StaticTestListItem[] = [];
    for (const f of discFiles.files) {
      if (options.signal?.aborted) {
        completeness.cancelled = true;
        break;
      }
      const readRes = readBoundedRegularFile(f, maxFileSize);
      if (!readRes.ok) {
        if (readRes.code === "invalid-utf8") {
          completeness.encodingErrors.push({ path: f, reason: readRes.reason });
        } else {
          completeness.unreadablePaths.push({ path: f, reason: readRes.reason });
        }
        continue;
      }
      const res = discoverTestsStaticDetailed(readRes.text, f);
      if (res.truncated || res.tests.length > maxStatic) {
        completeness.staticTruncated = true;
      }
      const rel = path.relative(project.workspaceRoot, f) || path.basename(f);
      const bounded = res.tests.slice(0, maxStatic);
      for (const dup of res.duplicateNames) {
        completeness.duplicateIdentities.push({
          workspaceRoot: project.workspaceRoot,
          canonicalFile: f,
          relativeFile: rel,
          testName: dup,
        });
      }
      for (const t of bounded) {
        items.push({
          file: rel,
          canonicalFile: f,
          name: t.name,
          kind: t.kind,
          line: t.line,
          column: t.column,
        });
      }
    }
    return {
      workspaceRoot: project.workspaceRoot,
      framework: project.framework,
      listMode: "static",
      staticItems: items,
      completeness: finalizeCompleteness(completeness),
    };
  }

  // Runtime inventory
  if (project.framework !== "native") {
    throw new TestConfigurationError(
      "Runtime inventory (--list-mode runtime) is only supported for --framework native."
    );
  }
  const suiteDeadline: MonotonicSuiteDeadline | undefined =
    options.timeouts?.suiteDeadline ??
    (options.timeouts?.suiteTimeoutMs !== undefined
      ? createMonotonicDeadline(options.timeouts.suiteTimeoutMs)
      : undefined);
  const effectiveRuntime: RuntimeConfig = {
    ...options.runtime,
    ...(project.config.execution?.env && !options.runtime?.env ? { env: project.config.execution.env } : {}),
  };
  const probe = await probeRuntime(effectiveRuntime, adapter, resolveExecutable, options.signal, suiteDeadline);
  if (probe.errorCode === "PROBE_CANCELLED" || options.signal?.aborted) {
    completeness.cancelled = true;
    return {
      workspaceRoot: project.workspaceRoot,
      framework: project.framework,
      listMode: "runtime",
      runtimeItems: [],
      completeness: finalizeCompleteness(completeness),
      error: { status: "cancelled", message: "Runtime inventory cancelled." },
    };
  }
  if (probe.errorCode === "PROBE_TIMEOUT" || suiteDeadline?.expired()) {
    return {
      workspaceRoot: project.workspaceRoot,
      framework: project.framework,
      listMode: "runtime",
      runtimeItems: [],
      completeness: finalizeCompleteness(completeness),
      error: { status: "timeout", message: probe.message || "Suite-wide deadline exceeded during runtime inventory." },
    };
  }
  if (
    !probe.ok ||
    !probe.capabilities ||
    probe.capabilities.testSupported !== true ||
    (Array.isArray(probe.capabilities.testProtocolVersions) &&
      !probe.capabilities.testProtocolVersions.includes(NATIVE_TEST_PROTOCOL_VERSION))
  ) {
    return {
      workspaceRoot: project.workspaceRoot,
      framework: project.framework,
      listMode: "runtime",
      runtimeItems: [],
      completeness: finalizeCompleteness(completeness),
      error: {
        status: "infrastructure-failure",
        message: probe.ok
          ? `MDL-Racket runtime lacks compatible native testing support (protocol ${NATIVE_TEST_PROTOCOL_VERSION}).`
          : probe.message,
      },
    };
  }

  const items: RuntimeTestListItem[] = [];
  for (const f of discFiles.files) {
    if (options.signal?.aborted) {
      completeness.cancelled = true;
      break;
    }
    const disc = await discoverNativeTestsRuntime(
      {
        workspaceRoot: project.workspaceRoot,
        entryFile: f,
        runtime: effectiveRuntime,
        timeouts: suiteDeadline ? { ...options.timeouts, suiteDeadline } : options.timeouts,
        signal: options.signal,
        maxStaticTests: options.limits?.maxStaticTests,
      },
      adapter,
      resolveExecutable
    );
    if (disc.staticTruncated) completeness.staticTruncated = true;
    for (const dup of disc.duplicateNames) {
      completeness.duplicateIdentities.push({
        workspaceRoot: project.workspaceRoot,
        canonicalFile: disc.file,
        relativeFile: disc.relativeFile,
        testName: dup,
      });
    }
    if (disc.error) {
      if (disc.error.status === "cancelled") {
        completeness.cancelled = true;
      } else {
        completeness.runtimeDiscoveryFailures.push({
          file: disc.relativeFile,
          status: disc.error.status,
          message: disc.error.message,
        });
      }
      return {
        workspaceRoot: project.workspaceRoot,
        framework: project.framework,
        listMode: "runtime",
        runtimeItems: items,
        completeness: finalizeCompleteness(completeness),
        error: {
          status:
            disc.error.status === "cancelled"
              ? "cancelled"
              : disc.error.status === "timeout"
                ? "timeout"
                : disc.error.status === "infrastructure-failure"
                  ? "infrastructure-failure"
                  : "discovery-failure",
          message: `Discovery failed for '${disc.relativeFile}': ${disc.error.message}`,
        },
      };
    }
    for (const t of disc.tests) {
      items.push({
        file: disc.relativeFile,
        canonicalFile: disc.file,
        name: t.identity.testName,
        registrationIndex: t.registrationIndex,
      });
    }
  }

  return {
    workspaceRoot: project.workspaceRoot,
    framework: project.framework,
    listMode: "runtime",
    runtimeItems: items,
    completeness: finalizeCompleteness(completeness),
  };
}

export async function runProjectTests(
  options: RunProjectTestsOptions,
  adapter: ProcessAdapter = defaultProcessAdapter,
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
): Promise<NativeTestSuiteResult> {
  const suiteStart = Date.now();
  if (options.timeouts?.initTimeoutMs !== undefined) {
    validateTimeoutMs(options.timeouts.initTimeoutMs, 15_000, "init");
  }
  if (options.timeouts?.testTimeoutMs !== undefined) {
    validateTimeoutMs(options.timeouts.testTimeoutMs, 30_000, "test");
  }
  if (options.timeouts?.overallTimeoutMs !== undefined) {
    validateTimeoutMs(options.timeouts.overallTimeoutMs, 60_000, "overall");
  }
  if (options.timeouts?.cleanupTimeoutMs !== undefined) {
    validateTimeoutMs(options.timeouts.cleanupTimeoutMs, 5_000, "cleanup");
  }
  if (options.timeouts?.suiteTimeoutMs !== undefined) {
    validateTimeoutMs(options.timeouts.suiteTimeoutMs, 60_000, "suite");
  }
  const suiteDeadline: MonotonicSuiteDeadline | undefined =
    options.timeouts?.suiteDeadline ??
    (options.timeouts?.suiteTimeoutMs !== undefined
      ? createMonotonicDeadline(options.timeouts.suiteTimeoutMs)
      : undefined);

  const project = loadTestProject(options.workspaceDir, options.framework);
  const discFiles = discoverProjectTestFiles(project, options.files ?? [], options.limits, options.signal);
  const completeness: DiscoveryCompleteness = { ...discFiles.completeness };

  const effectiveRuntime: RuntimeConfig = {
    ...options.runtime,
    ...(project.config.execution?.env && !options.runtime?.env ? { env: project.config.execution.env } : {}),
  };

  const probe = await probeRuntime(effectiveRuntime, adapter, resolveExecutable, options.signal, suiteDeadline);
  if (!probe.ok || !probe.capabilities) {
    const isCancelled = probe.errorCode === "PROBE_CANCELLED" || Boolean(options.signal?.aborted);
    const isTimeout = !isCancelled && probe.errorCode === "PROBE_TIMEOUT";
    if (isCancelled) completeness.cancelled = true;
    const outcomes: NativeTestOutcome[] = [
      {
        identity: {
          workspaceRoot: project.workspaceRoot,
          canonicalFile: project.workspaceRoot,
          relativeFile: ".",
          testName: "<runtime-probe>",
        },
        status: isCancelled ? "cancelled" : isTimeout ? "timeout" : "infrastructure-failure",
        durationMs: 0,
        initDurationMs: 0,
        message: probe.message,
        stdout: "",
        stderr: probe.stderr ?? "",
        outputTruncated: false,
      },
    ];
    return {
      planId: `${project.framework}-${Date.now()}`,
      workspaceRoot: project.workspaceRoot,
      protocolVersion: NATIVE_TEST_PROTOCOL_VERSION,
      outcomes,
      summary: summarizeNativeOutcomes(outcomes, Date.now() - suiteStart),
      completeness: finalizeCompleteness(completeness),
      abortedByCancellation: isCancelled,
      abortedByInfrastructure: !isCancelled && !isTimeout,
    };
  }

  const caps: RuntimeCapabilities = probe.capabilities;

  if (project.framework === "native") {
    if (
      caps.testSupported !== true ||
      (Array.isArray(caps.testProtocolVersions) &&
        !caps.testProtocolVersions.includes(NATIVE_TEST_PROTOCOL_VERSION))
    ) {
      const outcomes: NativeTestOutcome[] = [
        {
          identity: {
            workspaceRoot: project.workspaceRoot,
            canonicalFile: project.workspaceRoot,
            relativeFile: ".",
            testName: "<native-protocol>",
          },
          status: "infrastructure-failure",
          durationMs: 0,
          initDurationMs: 0,
          message:
            caps.testSupported !== true
              ? "Configured MDL-Racket runtime does not advertise native testing support (testSupported !== true)."
              : `MDL-Racket runtime does not support native test protocol version '${NATIVE_TEST_PROTOCOL_VERSION}'.`,
          stdout: "",
          stderr: "",
          outputTruncated: false,
        },
      ];
      return {
        planId: `native-${Date.now()}`,
        workspaceRoot: project.workspaceRoot,
        protocolVersion: NATIVE_TEST_PROTOCOL_VERSION,
        runtime: caps,
        outcomes,
        summary: summarizeNativeOutcomes(outcomes, Date.now() - suiteStart),
        completeness: finalizeCompleteness(completeness),
        abortedByCancellation: false,
        abortedByInfrastructure: true,
      };
    }

    const discoveries: NativeDiscoveryResult[] = [];
    const discoveryErrors: NativeTestOutcome[] = [];
    let abortedByCancellation = Boolean(options.signal?.aborted);
    let abortedByInfrastructure = false;

    for (const f of discFiles.files) {
      if (options.signal?.aborted || abortedByCancellation) {
        abortedByCancellation = true;
        completeness.cancelled = true;
        break;
      }
      if (suiteDeadline?.expired()) {
        const rel = path.relative(project.workspaceRoot, f) || path.basename(f);
        completeness.runtimeDiscoveryFailures.push({
          file: rel,
          status: "timeout",
          message: "Suite-wide deadline exceeded during runtime discovery.",
        });
        discoveryErrors.push({
          identity: {
            workspaceRoot: project.workspaceRoot,
            canonicalFile: f,
            relativeFile: rel,
            testName: `<init:${rel}>`,
          },
          status: "timeout",
          durationMs: 0,
          initDurationMs: 0,
          message: "Suite-wide deadline exceeded during runtime discovery.",
          source: { file: f },
          stdout: "",
          stderr: "",
          outputTruncated: false,
        });
        continue;
      }
      const effectiveDiscoveryTimeouts = clampTimeoutsToDeadline(options.timeouts, suiteDeadline);
      const disc = await discoverNativeTestsRuntime(
        {
          workspaceRoot: project.workspaceRoot,
          entryFile: f,
          runtime: effectiveRuntime,
          timeouts: effectiveDiscoveryTimeouts,
          signal: options.signal,
          maxStaticTests: options.limits?.maxStaticTests,
        },
        adapter,
        resolveExecutable
      );
      if (disc.staticTruncated) completeness.staticTruncated = true;
      if (disc.error) {
        if (disc.error.status === "cancelled") {
          abortedByCancellation = true;
          completeness.cancelled = true;
        } else {
          if (disc.error.status === "infrastructure-failure") {
            abortedByInfrastructure = true;
          }
          completeness.runtimeDiscoveryFailures.push({
            file: disc.relativeFile,
            status: disc.error.status,
            message: disc.error.message,
          });
        }
        discoveryErrors.push({
          identity: {
            workspaceRoot: project.workspaceRoot,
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

    const maxPlanItems = Math.min(
      options.limits?.maxPlanItems ?? HARD_MAX_PLAN_ITEMS,
      HARD_MAX_PLAN_ITEMS
    );
    const plan = buildNativeTestPlan(discoveries, {
      workspaceRoot: project.workspaceRoot,
      names: options.names,
      excludeNames: options.excludeNames,
      exactIdentities: options.exactIdentities,
      excludeIdentities: options.excludeIdentities,
      filter: options.filter,
      maxPlanItems,
    });
    if (plan.truncated) completeness.planTruncated = true;
    if (plan.duplicateIdentities.length > 0) {
      completeness.duplicateIdentities.push(...plan.duplicateIdentities);
    }

    const execResult = await executeNativeTestPlan(
      plan,
      {
        runtime: effectiveRuntime,
        capabilities: caps,
        timeouts:
          suiteDeadline !== undefined
            ? { ...options.timeouts, suiteDeadline }
            : options.timeouts,
        maxSuiteOutputBytes: options.limits?.maxSuiteOutputBytes,
        signal: options.signal,
        onTestStart: options.onTestStart,
        onTestFinish: options.onTestFinish,
        onOutput: options.onOutput,
      },
      adapter,
      resolveExecutable
    );
    if (execResult.abortedByCancellation) completeness.cancelled = true;

    const allOutcomes = [...discoveryErrors, ...execResult.outcomes];
    return {
      planId: execResult.planId,
      workspaceRoot: project.workspaceRoot,
      protocolVersion: NATIVE_TEST_PROTOCOL_VERSION,
      runtime: caps,
      outcomes: allOutcomes,
      summary: summarizeNativeOutcomes(allOutcomes, Date.now() - suiteStart),
      completeness: finalizeCompleteness(completeness),
      abortedByCancellation: abortedByCancellation || execResult.abortedByCancellation,
      abortedByInfrastructure: abortedByInfrastructure || execResult.abortedByInfrastructure,
    };
  }

  // Legacy marker-based execution (whole-file semantics, F-01 false-pass elimination)
  const runner = new MdlRuntimeRunner(adapter, resolveExecutable);
  const outcomes: NativeTestOutcome[] = [];
  const includeSet = options.names && options.names.length > 0 ? new Set(options.names) : undefined;
  const excludeSet = new Set(options.excludeNames ?? []);
  const filterLower = options.filter?.toLowerCase();
  const maxFileSize = Math.min(
    options.limits?.maxFileSizeBytes ?? project.config.limits.maxFileSize ?? HARD_MAX_FILE_SIZE,
    HARD_MAX_FILE_SIZE
  );
  const maxStatic = options.limits?.maxStaticTests ?? MAX_STATIC_DISCOVERED_TESTS;
  const overallTimeoutMs = options.timeouts?.overallTimeoutMs ?? 30_000;

  let abortedByCancellation = Boolean(options.signal?.aborted);
  let abortedByInfrastructure = false;
  const reportedRequestedNames = new Set<string>();
  const maxSuiteOutputBytes = Math.min(
    options.limits?.maxSuiteOutputBytes ?? DEFAULT_MAX_SUITE_OUTPUT_BYTES,
    HARD_MAX_SUITE_OUTPUT_BYTES
  );
  let retainedOutputBytes = 0;
  const pushBoundedOutcome = (o: NativeTestOutcome): void => {
    const bounded = enforceAggregateOutcomeOutput(o, maxSuiteOutputBytes - retainedOutputBytes);
    retainedOutputBytes += bounded.bytesUsed;
    outcomes.push(bounded.outcome);
  };

  for (const f of discFiles.files) {
    const rel = path.relative(project.workspaceRoot, f) || path.basename(f);
    if (abortedByInfrastructure) {
      outcomes.push({
        identity: {
          workspaceRoot: project.workspaceRoot,
          canonicalFile: f,
          relativeFile: rel,
          testName: `<file:${rel}>`,
        },
        status: "infrastructure-failure",
        durationMs: 0,
        initDurationMs: 0,
        message: "Legacy test execution halted due to prior infrastructure failure.",
        source: { file: f },
        stdout: "",
        stderr: "",
        outputTruncated: false,
      });
      continue;
    }
    if (suiteDeadline?.expired()) {
      outcomes.push({
        identity: {
          workspaceRoot: project.workspaceRoot,
          canonicalFile: f,
          relativeFile: rel,
          testName: `<file:${rel}>`,
        },
        status: "timeout",
        durationMs: 0,
        initDurationMs: 0,
        message: "Suite-wide deadline exceeded before legacy file execution.",
        source: { file: f },
        stdout: "",
        stderr: "",
        outputTruncated: false,
      });
      continue;
    }
    if (options.signal?.aborted || abortedByCancellation) {
      abortedByCancellation = true;
      completeness.cancelled = true;
      outcomes.push({
        identity: {
          workspaceRoot: project.workspaceRoot,
          canonicalFile: f,
          relativeFile: rel,
          testName: `<file:${rel}>`,
        },
        status: "cancelled",
        durationMs: 0,
        initDurationMs: 0,
        message: "Legacy test execution cancelled before start.",
        source: { file: f },
        stdout: "",
        stderr: "",
        outputTruncated: false,
      });
      continue;
    }

    const readRes = readBoundedRegularFile(f, maxFileSize);
    if (!readRes.ok) {
      if (readRes.code === "invalid-utf8") {
        completeness.encodingErrors.push({ path: f, reason: readRes.reason });
      } else {
        completeness.unreadablePaths.push({ path: f, reason: readRes.reason });
      }
      outcomes.push({
        identity: {
          workspaceRoot: project.workspaceRoot,
          canonicalFile: f,
          relativeFile: rel,
          testName: `<file:${rel}>`,
        },
        status: "infrastructure-failure",
        durationMs: 0,
        initDurationMs: 0,
        message: `Failed to read '${rel}': ${readRes.reason}`,
        source: { file: f },
        stdout: "",
        stderr: "",
        outputTruncated: false,
      });
      continue;
    }

    const firstLine = readRes.text.split(/\r?\n/, 1)[0] ?? "";
    const mode = detectExecutionModeFromFirstLine(firstLine);
    const staticDisc = discoverTestsStaticDetailed(readRes.text, f);
    if (staticDisc.truncated || staticDisc.tests.length > maxStatic) {
      completeness.staticTruncated = true;
    }
    for (const dup of staticDisc.duplicateNames) {
      completeness.duplicateIdentities.push({
        workspaceRoot: project.workspaceRoot,
        canonicalFile: f,
        relativeFile: rel,
        testName: dup,
      });
    }

    const selectedNames = staticDisc.tests
      .slice(0, maxStatic)
      .map((t) => t.name)
      .filter(
        (n) =>
          (!includeSet || includeSet.has(n)) &&
          !excludeSet.has(n) &&
          (!filterLower || n.toLowerCase().includes(filterLower))
      );

    if (selectedNames.length === 0 && staticDisc.tests.length > 0 && (includeSet || excludeSet.size > 0 || filterLower)) {
      continue;
    }

    const remainingLegacyMs =
      suiteDeadline !== undefined
        ? Math.max(1, Math.ceil(suiteDeadline.remainingMs()))
        : overallTimeoutMs;
    const session = runner.start({
      entryFile: f,
      workingDirectory: project.workspaceRoot,
      mode,
      runtime: effectiveRuntime,
      timeoutMs: Math.min(overallTimeoutMs, remainingLegacyMs),
    });
    const onAbort = (): void => {
      void session.cancel();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    session.endStdin();
    const execOutcome = await session.done;
    options.signal?.removeEventListener("abort", onAbort);

    if (execOutcome.status === "cancelled") {
      abortedByCancellation = true;
      completeness.cancelled = true;
    } else if (execOutcome.status === "infrastructure-failure") {
      abortedByInfrastructure = true;
    }

    const parsed = parseTestMarkers(execOutcome.stdout);
    const agg = aggregateTestSuite(selectedNames, execOutcome, parsed);

    const selectedSet = new Set(selectedNames);
    const unselectedSiblingFailures = parsed.cases.filter(
      (c) => !selectedSet.has(c.name) && c.status === "failed"
    );

    const matchingCases = agg.cases.filter(
      (c) =>
        (!includeSet || includeSet.has(c.name)) &&
        !excludeSet.has(c.name) &&
        (!filterLower || c.name.toLowerCase().includes(filterLower))
    );
    const multiChild = matchingCases.length > 1;
    const emittedChildOutcomes: NativeTestOutcome[] = [];
    for (const c of matchingCases) {
      reportedRequestedNames.add(c.name);
      // Eliminate O(N * output) report amplification in legacy whole-file runs:
      // omit redundant full-file stdout/stderr on passing children when multiple children exist,
      // and cap per-child output to MAX_LEGACY_CHILD_OUTPUT_BYTES.
      let childStdout = "";
      let childStderr = "";
      let childTruncated = false;
      const omitted = multiChild && c.status === "passed";
      if (!omitted) {
        const cappedOut = capUtf8String(execOutcome.stdout, MAX_LEGACY_CHILD_OUTPUT_BYTES);
        const cappedErr = capUtf8String(execOutcome.stderr, MAX_LEGACY_CHILD_OUTPUT_BYTES);
        childStdout = cappedOut.text;
        childStderr = cappedErr.text;
        childTruncated = execOutcome.outputTruncated || cappedOut.truncated || cappedErr.truncated;
      }
      emittedChildOutcomes.push({
        identity: { workspaceRoot: project.workspaceRoot, canonicalFile: f, relativeFile: rel, testName: c.name },
        status: c.status,
        durationMs: execOutcome.durationMs,
        initDurationMs: 0,
        message: c.message,
        source: { file: f },
        stdout: childStdout,
        stderr: childStderr,
        outputTruncated: childTruncated,
        ...(omitted ? { outputOmitted: true } : {}),
      });
    }

    // F-01: Preserve authoritative file-level execution failure independently of selected child markers.
    const fileLevelReasons: string[] = [];
    if (execOutcome.status !== "success") {
      fileLevelReasons.push(execOutcome.errorMessage ?? `Process status: ${execOutcome.status}`);
    }
    if (execOutcome.outputTruncated) {
      fileLevelReasons.push("Authoritative stdout/stderr output was truncated.");
    }
    if (parsed.malformedLines.length > 0) {
      fileLevelReasons.push(`Malformed test marker(s): ${parsed.malformedLines.join("; ")}`);
    }
    if (parsed.duplicateNames.length > 0) {
      fileLevelReasons.push(`Duplicate test marker(s): ${parsed.duplicateNames.join(", ")}`);
    }
    if (staticDisc.duplicateNames.length > 0) {
      fileLevelReasons.push(`Duplicate static test definition(s): ${staticDisc.duplicateNames.join(", ")}`);
    }
    if (unselectedSiblingFailures.length > 0) {
      fileLevelReasons.push(
        `Unselected sibling test(s) failed during whole-file run: ${unselectedSiblingFailures.map((c) => c.name).join(", ")}`
      );
    }

    if (emittedChildOutcomes.length === 0) {
      if (agg.status !== "no-tests" || fileLevelReasons.length > 0) {
        const fileStatus: NativeTestOutcomeStatus =
          execOutcome.status === "cancelled"
            ? "cancelled"
            : execOutcome.status === "timeout"
              ? "timeout"
              : execOutcome.status === "infrastructure-failure"
                ? "infrastructure-failure"
                : agg.status === "passed" && fileLevelReasons.length === 0
                  ? "passed"
                  : "failed";
        pushBoundedOutcome({
          identity: { workspaceRoot: project.workspaceRoot, canonicalFile: f, relativeFile: rel, testName: `<file:${rel}>` },
          status: fileStatus,
          durationMs: execOutcome.durationMs,
          initDurationMs: 0,
          message:
            fileLevelReasons.length > 0
              ? fileLevelReasons.join(" | ")
              : execOutcome.errorMessage ?? `Legacy suite status: ${agg.status}`,
          source: { file: f },
          stdout: execOutcome.stdout,
          stderr: execOutcome.stderr,
          outputTruncated: execOutcome.outputTruncated,
        });
      }
    } else {
      for (const childOutcome of emittedChildOutcomes) {
        pushBoundedOutcome(childOutcome);
      }
      if (fileLevelReasons.length > 0) {
        const fileStatus: NativeTestOutcomeStatus =
          execOutcome.status === "cancelled"
            ? "cancelled"
            : execOutcome.status === "timeout"
              ? "timeout"
              : execOutcome.status === "infrastructure-failure"
                ? "infrastructure-failure"
                : "failed";
        pushBoundedOutcome({
          identity: { workspaceRoot: project.workspaceRoot, canonicalFile: f, relativeFile: rel, testName: `<file:${rel}>` },
          status: fileStatus,
          durationMs: execOutcome.durationMs,
          initDurationMs: 0,
          message: fileLevelReasons.join(" | "),
          source: { file: f },
          stdout: execOutcome.stdout,
          stderr: execOutcome.stderr,
          outputTruncated: execOutcome.outputTruncated,
        });
      }
    }
  }

  // F-01: Explicitly requested --name tests that were not found/reported in any file cannot silently disappear.
  if (includeSet) {
    for (const reqName of includeSet) {
      if (excludeSet.has(reqName) || reportedRequestedNames.has(reqName)) continue;
      outcomes.push({
        identity: {
          workspaceRoot: project.workspaceRoot,
          canonicalFile: project.workspaceRoot,
          relativeFile: ".",
          testName: reqName,
        },
        status: "missing",
        durationMs: 0,
        initDurationMs: 0,
        message: `Requested legacy test '${reqName}' was not discovered or reported in any test file.`,
        stdout: "",
        stderr: "",
        outputTruncated: false,
      });
    }
  }

  return {
    planId: `legacy-${Date.now()}`,
    workspaceRoot: project.workspaceRoot,
    protocolVersion: NATIVE_TEST_PROTOCOL_VERSION,
    runtime: caps,
    outcomes,
    summary: summarizeNativeOutcomes(outcomes, Date.now() - suiteStart),
    completeness: finalizeCompleteness(completeness),
    abortedByCancellation,
    abortedByInfrastructure,
  };
}
