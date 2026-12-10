import * as crypto from "node:crypto";
import * as path from "node:path";
import { HARD_MAX_FILE_SIZE } from "@mdl-tools/syntax";
import { readBoundedRegularFile } from "@mdl-tools/workspace";
import { probeRuntime } from "./discovery";
import {
  createMonotonicDeadline,
  DEFAULT_NATIVE_INIT_TIMEOUT_MS,
  DEFAULT_NATIVE_OVERALL_TIMEOUT_MS,
  DEFAULT_NATIVE_TEST_TIMEOUT_MS,
  MonotonicSuiteDeadline,
  NATIVE_TEST_PROTOCOL_VERSION,
  NativeProtocolTimeouts,
  NativeTestOutcomeStatus,
  NativeTestSourceAttribution,
  nextBoundedRequestId,
  runTestProtocolRequest,
} from "./nativeTestProtocol";
import { defaultProcessAdapter, resolveTrustedExecutable, sliceUtf8Safe } from "./runner";

export const DEFAULT_MAX_SUITE_OUTPUT_BYTES = 4 * 1024 * 1024;
export const HARD_MAX_SUITE_OUTPUT_BYTES = 8 * 1024 * 1024;
import { discoverTestsStaticDetailed } from "./testing";
import {
  ExecutionMode,
  ProcessAdapter,
  RuntimeCapabilities,
  RuntimeConfig,
  TestCaseInfo,
} from "./types";

export interface NativeTestIdentity {
  workspaceRoot: string;
  canonicalFile: string;
  relativeFile: string;
  testName: string;
  registrationIndex?: number;
}

export function nativeTestIdentityKey(id: NativeTestIdentity): string {
  return JSON.stringify([id.workspaceRoot, id.canonicalFile, id.testName]);
}

export interface DiscoveryCompleteness {
  complete: boolean;
  reasons: string[];
  filesTruncated: boolean;
  dirTraversalTruncated: boolean;
  staticTruncated: boolean;
  planTruncated: boolean;
  unreadablePaths: Array<{ path: string; reason: string }>;
  encodingErrors: Array<{ path: string; reason: string }>;
  duplicateIdentities: NativeTestIdentity[];
  runtimeDiscoveryFailures: Array<{ file: string; status: NativeTestOutcomeStatus; message: string }>;
  cancelled: boolean;
}

export function createEmptyCompleteness(): DiscoveryCompleteness {
  return {
    complete: true,
    reasons: [],
    filesTruncated: false,
    dirTraversalTruncated: false,
    staticTruncated: false,
    planTruncated: false,
    unreadablePaths: [],
    encodingErrors: [],
    duplicateIdentities: [],
    runtimeDiscoveryFailures: [],
    cancelled: false,
  };
}

export function finalizeCompleteness(c: DiscoveryCompleteness): DiscoveryCompleteness {
  const reasons: string[] = [];
  if (c.filesTruncated) reasons.push("Test file discovery reached maxFiles limit.");
  if (c.dirTraversalTruncated) reasons.push("Directory traversal reached entry or depth limit.");
  if (c.staticTruncated) reasons.push("Static test discovery reached per-file limit.");
  if (c.planTruncated) reasons.push("Execution plan reached maxPlanItems limit.");
  if (c.unreadablePaths.length > 0) {
    reasons.push(`${c.unreadablePaths.length} unreadable path(s) encountered during discovery.`);
  }
  if (c.encodingErrors.length > 0) {
    reasons.push(`${c.encodingErrors.length} file(s) failed UTF-8 validation.`);
  }
  if (c.duplicateIdentities.length > 0) {
    reasons.push(`${c.duplicateIdentities.length} duplicate test identity/identities detected.`);
  }
  if (c.runtimeDiscoveryFailures.length > 0) {
    reasons.push(`${c.runtimeDiscoveryFailures.length} file(s) failed runtime inventory discovery.`);
  }
  if (c.cancelled) reasons.push("Discovery was cancelled.");
  return {
    ...c,
    reasons,
    complete: reasons.length === 0,
  };
}

export interface NativeTestInventoryEntry {
  identity: NativeTestIdentity;
  registrationIndex: number;
  staticCandidate?: TestCaseInfo;
}

export interface NativeTestPlanItem {
  identity: NativeTestIdentity;
  mode?: ExecutionMode;
  sourceSha256: string;
  registrationIndex?: number;
  staticLine?: number;
  staticColumn?: number;
  missing?: boolean;
}

export interface NativeTestPlan {
  planId: string;
  workspaceRoot: string;
  items: NativeTestPlanItem[];
  duplicateIdentities: NativeTestIdentity[];
  truncated: boolean;
}

export interface NativeTestOutcome {
  identity: NativeTestIdentity;
  status: NativeTestOutcomeStatus;
  durationMs: number;
  initDurationMs: number;
  message?: string;
  expected?: string;
  actual?: string;
  expectedTruncated?: boolean;
  actualTruncated?: boolean;
  source?: NativeTestSourceAttribution;
  stdout: string;
  stderr: string;
  outputTruncated: boolean;
  outputOmitted?: boolean;
  registrationIndex?: number;
  cleanupError?: string;
}

export function clampTimeoutsToDeadline(
  timeouts: NativeProtocolTimeouts | undefined,
  deadline: MonotonicSuiteDeadline | undefined
): NativeProtocolTimeouts | undefined {
  if (!deadline) return timeouts;
  const rem = Math.max(1, Math.ceil(deadline.remainingMs()));
  return {
    ...timeouts,
    initTimeoutMs: Math.min(timeouts?.initTimeoutMs ?? DEFAULT_NATIVE_INIT_TIMEOUT_MS, rem),
    testTimeoutMs: Math.min(timeouts?.testTimeoutMs ?? DEFAULT_NATIVE_TEST_TIMEOUT_MS, rem),
    overallTimeoutMs: Math.min(timeouts?.overallTimeoutMs ?? DEFAULT_NATIVE_OVERALL_TIMEOUT_MS, rem),
    // Cleanup retains its own separately bounded grace window even when suiteDeadline expires.
    ...(timeouts?.cleanupTimeoutMs !== undefined ? { cleanupTimeoutMs: timeouts.cleanupTimeoutMs } : {}),
  };
}

export function enforceAggregateOutcomeOutput(
  outcome: NativeTestOutcome,
  remainingBytes: number
): { outcome: NativeTestOutcome; bytesUsed: number } {
  if (outcome.outputOmitted) {
    return {
      outcome: { ...outcome, stdout: "", stderr: "", outputOmitted: true },
      bytesUsed: 0,
    };
  }
  if (!outcome.stdout && !outcome.stderr) {
    return { outcome, bytesUsed: 0 };
  }
  if (remainingBytes <= 0) {
    return {
      outcome: {
        ...outcome,
        stdout: "",
        stderr: "",
        outputTruncated: true,
        outputOmitted: true,
      },
      bytesUsed: 0,
    };
  }
  const outBuf = Buffer.from(outcome.stdout, "utf8");
  const errBuf = Buffer.from(outcome.stderr, "utf8");
  const totalBytes = outBuf.length + errBuf.length;
  if (totalBytes <= remainingBytes) {
    return { outcome, bytesUsed: totalBytes };
  }
  const slicedOut = outBuf.length <= remainingBytes ? outcome.stdout : sliceUtf8Safe(outBuf, remainingBytes).toString("utf8");
  const outUsed = Buffer.byteLength(slicedOut, "utf8");
  const remAfterOut = Math.max(0, remainingBytes - outUsed);
  const slicedErr = errBuf.length <= remAfterOut ? outcome.stderr : sliceUtf8Safe(errBuf, remAfterOut).toString("utf8");
  const errUsed = Buffer.byteLength(slicedErr, "utf8");
  return {
    outcome: {
      ...outcome,
      stdout: slicedOut,
      stderr: slicedErr,
      outputTruncated: true,
    },
    bytesUsed: outUsed + errUsed,
  };
}

export interface NativeTestSuiteSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  errors: number;
  timeouts: number;
  cancelled: number;
  missing: number;
  stale: number;
  infrastructureFailures: number;
  durationMs: number;
}

export interface NativeTestSuiteResult {
  planId: string;
  workspaceRoot: string;
  protocolVersion: string;
  runtime?: RuntimeCapabilities;
  outcomes: NativeTestOutcome[];
  summary: NativeTestSuiteSummary;
  completeness?: DiscoveryCompleteness;
  abortedByCancellation: boolean;
  abortedByInfrastructure: boolean;
}

export interface NativeDiscoveryResult {
  file: string;
  relativeFile: string;
  initDurationMs: number;
  tests: NativeTestInventoryEntry[];
  staticOnlyCandidates: TestCaseInfo[];
  duplicateNames: string[];
  staticTruncated?: boolean;
  sourceSha256: string;
  error?: {
    status: NativeTestOutcomeStatus;
    message: string;
    source?: NativeTestSourceAttribution;
  };
}

export function sha256File(filePath: string, maxBytes: number = HARD_MAX_FILE_SIZE): string | undefined {
  const res = readBoundedRegularFile(filePath, maxBytes);
  if (!res.ok) return undefined;
  return crypto.createHash("sha256").update(res.text, "utf8").digest("hex");
}

/**
 * Execute `listTests` against `mdl/test-protocol` in a fresh subprocess.
 * NOTE: Runtime inventory loads and executes test-file top-level initialization code
 * (it is NOT side-effect-free). Static discovery must be used when execution is not intended.
 */
export async function discoverNativeTestsRuntime(
  options: {
    workspaceRoot: string;
    entryFile: string;
    mode?: ExecutionMode;
    runtime?: RuntimeConfig;
    timeouts?: NativeProtocolTimeouts & { suiteDeadlineMs?: number };
    signal?: AbortSignal;
    maxStaticTests?: number;
  },
  adapter: ProcessAdapter = defaultProcessAdapter,
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
): Promise<NativeDiscoveryResult> {
  const canonicalRoot = path.resolve(options.workspaceRoot);
  const canonicalEntry = path.resolve(canonicalRoot, options.entryFile);
  const relativeFile = path.relative(canonicalRoot, canonicalEntry) || path.basename(canonicalEntry);
  const sourceSha256 = sha256File(canonicalEntry) ?? "";

  let staticCandidates: TestCaseInfo[] = [];
  let staticTruncated = false;
  const boundedRead = readBoundedRegularFile(canonicalEntry, HARD_MAX_FILE_SIZE);
  if (boundedRead.ok) {
    const staticRes = discoverTestsStaticDetailed(boundedRead.text, canonicalEntry);
    staticCandidates = staticRes.tests;
    staticTruncated = staticRes.truncated;
    if (options.maxStaticTests !== undefined && staticCandidates.length > options.maxStaticTests) {
      staticCandidates = staticCandidates.slice(0, options.maxStaticTests);
      staticTruncated = true;
    }
  }

  if (options.timeouts?.suiteDeadline?.expired()) {
    return {
      file: canonicalEntry,
      relativeFile,
      initDurationMs: 0,
      tests: [],
      staticOnlyCandidates: staticCandidates,
      duplicateNames: [],
      staticTruncated,
      sourceSha256,
      error: {
        status: "timeout",
        message: "Suite-wide deadline exceeded before file discovery.",
        source: { file: canonicalEntry },
      },
    };
  }

  const rawRes = await runTestProtocolRequest(
    {
      op: "listTests",
      rootDir: canonicalRoot,
      entryFile: canonicalEntry,
      mode: options.mode,
    },
    {
      runtime: options.runtime,
      timeouts: clampTimeoutsToDeadline(options.timeouts, options.timeouts?.suiteDeadline),
      signal: options.signal,
    },
    adapter,
    resolveExecutable
  );

  if (rawRes.protocolError) {
    return {
      file: canonicalEntry,
      relativeFile,
      initDurationMs: rawRes.initDurationMs ?? 0,
      tests: [],
      staticOnlyCandidates: staticCandidates,
      duplicateNames: [],
      staticTruncated,
      sourceSha256,
      error: {
        status: rawRes.protocolError.status,
        message: rawRes.protocolError.message,
        source: { file: canonicalEntry },
      },
    };
  }

  if (rawRes.errorFrame) {
    const st: NativeTestOutcomeStatus =
      rawRes.errorFrame.status === "quit"
        ? "quit"
        : rawRes.errorFrame.code === "LOAD_ERROR"
          ? "load-error"
          : "discovery-failure";
    return {
      file: canonicalEntry,
      relativeFile,
      initDurationMs: rawRes.errorFrame.initDurationMs ?? 0,
      tests: [],
      staticOnlyCandidates: staticCandidates,
      duplicateNames: [],
      staticTruncated,
      sourceSha256,
      error: {
        status: st,
        message: rawRes.errorFrame.message,
        source: rawRes.errorFrame.source,
      },
    };
  }

  const runtimeTests = rawRes.inventory ?? [];
  const staticByName = new Map<string, TestCaseInfo>();
  for (const c of staticCandidates) {
    if (!staticByName.has(c.name)) staticByName.set(c.name, c);
  }

  const seenNames = new Set<string>();
  const duplicateNames: string[] = [];
  const entries: NativeTestInventoryEntry[] = [];
  const matchedStaticNames = new Set<string>();

  for (const rt of runtimeTests) {
    if (seenNames.has(rt.name)) {
      duplicateNames.push(rt.name);
      continue;
    }
    seenNames.add(rt.name);
    const matched = staticByName.get(rt.name);
    if (matched) matchedStaticNames.add(rt.name);
    entries.push({
      identity: {
        workspaceRoot: canonicalRoot,
        canonicalFile: canonicalEntry,
        relativeFile,
        testName: rt.name,
        registrationIndex: rt.registrationIndex,
      },
      registrationIndex: rt.registrationIndex,
      staticCandidate: matched,
    });
  }

  const staticOnlyCandidates = staticCandidates.filter((c) => !matchedStaticNames.has(c.name));

  return {
    file: canonicalEntry,
    relativeFile,
    initDurationMs: rawRes.initDurationMs ?? 0,
    tests: entries,
    staticOnlyCandidates,
    duplicateNames,
    staticTruncated,
    sourceSha256,
  };
}

/**
 * Consistency model for native execution plans:
 * - Each planned item records the entry-file SHA-256 and runtime `registrationIndex`
 *   observed during `listTests`.
 * - Before spawning `runTest`, `executeNativeTestPlan` re-hashes the entry file and
 *   marks the item `stale-plan` if the entry file changed or was deleted.
 * - During `runTest`, `testStarted` and `testResult` `registrationIndex` are checked
 *   against the planned `registrationIndex` to catch registration-order shifts.
 * - Limitations: Host-side SHA-256 does NOT snapshot `FLOAD`ed dependencies, cannot
 *   eliminate TOCTOU between host hash and runtime load, and does not isolate
 *   dynamic registrations or external state.
 */
export function buildNativeTestPlan(
  discoveries: NativeDiscoveryResult[],
  selection: {
    workspaceRoot: string;
    names?: string[];
    excludeNames?: string[];
    exactIdentities?: NativeTestIdentity[];
    excludeIdentities?: NativeTestIdentity[];
    files?: string[];
    filter?: string;
    mode?: ExecutionMode;
    maxPlanItems?: number;
  }
): NativeTestPlan {
  const maxItems = selection.maxPlanItems ?? 4096;
  const includeSet = selection.names && selection.names.length > 0 ? new Set(selection.names) : undefined;
  const excludeSet = new Set(selection.excludeNames ?? []);
  const exactIncludeSet =
    selection.exactIdentities && selection.exactIdentities.length > 0
      ? new Set(selection.exactIdentities.map((id) => nativeTestIdentityKey(id)))
      : undefined;
  const exactExcludeSet = new Set(
    (selection.excludeIdentities ?? []).map((id) => nativeTestIdentityKey(id))
  );
  const fileSet =
    selection.files && selection.files.length > 0
      ? new Set(selection.files.map((f) => path.resolve(selection.workspaceRoot, f)))
      : undefined;
  const filterLower = selection.filter ? selection.filter.toLowerCase() : undefined;

  const seenKeys = new Set<string>();
  const duplicateIdentities: NativeTestIdentity[] = [];
  const items: NativeTestPlanItem[] = [];
  let truncated = false;

  for (const disc of discoveries) {
    for (const dupName of disc.duplicateNames) {
      duplicateIdentities.push({
        workspaceRoot: path.resolve(selection.workspaceRoot),
        canonicalFile: disc.file,
        relativeFile: disc.relativeFile,
        testName: dupName,
      });
    }
    if (fileSet && !fileSet.has(disc.file)) {
      continue;
    }
    for (const entry of disc.tests) {
      const name = entry.identity.testName;
      const key = nativeTestIdentityKey(entry.identity);

      // Overlapping parent/child selection: exactIdentities OR (names/file/all)
      if (exactIncludeSet && !exactIncludeSet.has(key)) {
        if (!includeSet || !includeSet.has(name)) continue;
      } else if (includeSet && !includeSet.has(name)) {
        continue;
      }

      if (excludeSet.has(name) || exactExcludeSet.has(key)) continue;
      if (filterLower !== undefined && !name.toLowerCase().includes(filterLower)) continue;

      if (seenKeys.has(key)) {
        duplicateIdentities.push(entry.identity);
        continue;
      }
      if (items.length >= maxItems) {
        truncated = true;
        break;
      }
      seenKeys.add(key);
      items.push({
        identity: entry.identity,
        mode: selection.mode,
        sourceSha256: disc.sourceSha256,
        registrationIndex: entry.registrationIndex,
        staticLine: entry.staticCandidate?.line,
        staticColumn: entry.staticCandidate?.column,
      });
    }
    if (truncated) break;
  }

  // Explicitly add requested names that were missing from all discovered files
  if (includeSet && !truncated) {
    const matchedNames = new Set(items.map((it) => it.identity.testName));
    for (const reqName of includeSet) {
      if (excludeSet.has(reqName) || matchedNames.has(reqName)) continue;
      if (items.length >= maxItems) {
        truncated = true;
        break;
      }
      const fallbackDisc = discoveries[0];
      if (!fallbackDisc) {
        items.push({
          identity: {
            workspaceRoot: path.resolve(selection.workspaceRoot),
            canonicalFile: "",
            relativeFile: ".",
            testName: reqName,
          },
          mode: selection.mode,
          sourceSha256: "",
          missing: true,
        });
      } else {
        const identity: NativeTestIdentity = {
          workspaceRoot: path.resolve(selection.workspaceRoot),
          canonicalFile: fallbackDisc.file,
          relativeFile: fallbackDisc.relativeFile,
          testName: reqName,
        };
        items.push({
          identity,
          mode: selection.mode,
          sourceSha256: fallbackDisc.sourceSha256,
          missing: true,
        });
      }
    }
  }

  if (selection.exactIdentities && !truncated) {
    for (const exactId of selection.exactIdentities) {
      const key = nativeTestIdentityKey(exactId);
      if (seenKeys.has(key) || exactExcludeSet.has(key) || excludeSet.has(exactId.testName)) continue;
      if (items.length >= maxItems) {
        truncated = true;
        break;
      }
      seenKeys.add(key);
      items.push({
        identity: exactId,
        mode: selection.mode,
        sourceSha256: "",
        missing: true,
      });
    }
  }

  return {
    planId: nextBoundedRequestId(),
    workspaceRoot: path.resolve(selection.workspaceRoot),
    items,
    duplicateIdentities,
    truncated,
  };
}

export function summarizeNativeOutcomes(
  outcomes: NativeTestOutcome[],
  durationMs: number
): NativeTestSuiteSummary {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let errors = 0;
  let timeouts = 0;
  let cancelled = 0;
  let missing = 0;
  let stale = 0;
  let infrastructureFailures = 0;

  for (const o of outcomes) {
    switch (o.status) {
      case "passed":
        passed++;
        break;
      case "failed":
        failed++;
        break;
      case "skipped":
        skipped++;
        break;
      case "timeout":
        timeouts++;
        break;
      case "cancelled":
        cancelled++;
        break;
      case "missing":
        missing++;
        break;
      case "stale-plan":
        stale++;
        break;
      case "infrastructure-failure":
      case "discovery-failure":
        infrastructureFailures++;
        break;
      case "mdl-error":
      case "host-error":
      case "quit":
      case "load-error":
        errors++;
        break;
    }
  }

  return {
    total: outcomes.length,
    passed,
    failed,
    skipped,
    errors,
    timeouts,
    cancelled,
    missing,
    stale,
    infrastructureFailures,
    durationMs,
  };
}

export async function executeNativeTestPlan(
  plan: NativeTestPlan,
  options: {
    runtime?: RuntimeConfig;
    capabilities?: RuntimeCapabilities;
    timeouts?: NativeProtocolTimeouts & { suiteDeadlineMs?: number };
    maxSuiteOutputBytes?: number;
    signal?: AbortSignal;
    onTestStart?: (item: NativeTestPlanItem) => void;
    onTestFinish?: (outcome: NativeTestOutcome) => void;
    onOutput?: (item: NativeTestPlanItem, stream: "stdout" | "stderr", text: string) => void;
  } = {},
  adapter: ProcessAdapter = defaultProcessAdapter,
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
): Promise<NativeTestSuiteResult> {
  const suiteStart = Date.now();
  const suiteDeadline =
    options.timeouts?.suiteDeadline ??
    (options.timeouts?.suiteTimeoutMs !== undefined
      ? createMonotonicDeadline(options.timeouts.suiteTimeoutMs)
      : undefined);
  let caps = options.capabilities;
  if (!caps) {
    const probe = await probeRuntime(
      options.runtime ?? {},
      adapter,
      resolveExecutable,
      options.signal,
      suiteDeadline
    );
    if (!probe.ok || !probe.capabilities) {
      const isCancelled = probe.errorCode === "PROBE_CANCELLED" || Boolean(options.signal?.aborted);
      const isTimeout = !isCancelled && probe.errorCode === "PROBE_TIMEOUT";
      const outcomes: NativeTestOutcome[] = plan.items.map((item) => ({
        identity: item.identity,
        status: isCancelled ? "cancelled" : isTimeout ? "timeout" : "infrastructure-failure",
        durationMs: 0,
        initDurationMs: 0,
        message: probe.message,
        source: { file: item.identity.canonicalFile },
        stdout: "",
        stderr: probe.stderr ?? "",
        outputTruncated: false,
      }));
      return {
        planId: plan.planId,
        workspaceRoot: plan.workspaceRoot,
        protocolVersion: NATIVE_TEST_PROTOCOL_VERSION,
        outcomes,
        summary: summarizeNativeOutcomes(outcomes, Date.now() - suiteStart),
        abortedByCancellation: isCancelled,
        abortedByInfrastructure: !isCancelled && !isTimeout,
      };
    }
    caps = probe.capabilities;
  }

  if (
    caps.testSupported !== true ||
    (Array.isArray(caps.testProtocolVersions) &&
      !caps.testProtocolVersions.includes(NATIVE_TEST_PROTOCOL_VERSION))
  ) {
    const outcomes: NativeTestOutcome[] = plan.items.map((item) => ({
      identity: item.identity,
      status: "infrastructure-failure",
      durationMs: 0,
      initDurationMs: 0,
      message:
        caps.testSupported !== true
          ? "Configured MDL-Racket runtime does not advertise native testing support (testSupported !== true)."
          : `MDL-Racket runtime does not support native test protocol version '${NATIVE_TEST_PROTOCOL_VERSION}'.`,
      source: { file: item.identity.canonicalFile },
      stdout: "",
      stderr: "",
      outputTruncated: false,
    }));
    return {
      planId: plan.planId,
      workspaceRoot: plan.workspaceRoot,
      protocolVersion: NATIVE_TEST_PROTOCOL_VERSION,
      runtime: caps,
      outcomes,
      summary: summarizeNativeOutcomes(outcomes, Date.now() - suiteStart),
      abortedByCancellation: false,
      abortedByInfrastructure: true,
    };
  }

  const outcomes: NativeTestOutcome[] = [];
  for (const dupId of plan.duplicateIdentities) {
    outcomes.push({
      identity: dupId,
      status: "discovery-failure",
      durationMs: 0,
      initDurationMs: 0,
      message: `Duplicate test registration '${dupId.testName}' in '${dupId.relativeFile}'.`,
      source: { file: dupId.canonicalFile },
      stdout: "",
      stderr: "",
      outputTruncated: false,
    });
  }
  let abortedByCancellation = false;
  let abortedByInfrastructure = false;
  const maxSuiteOutputBytes = Math.min(
    options.maxSuiteOutputBytes ?? DEFAULT_MAX_SUITE_OUTPUT_BYTES,
    HARD_MAX_SUITE_OUTPUT_BYTES
  );
  let retainedOutputBytes = 0;

  for (let i = 0; i < plan.items.length; i++) {
    const item = plan.items[i];
    if (abortedByInfrastructure) {
      const infraOutcome: NativeTestOutcome = {
        identity: item.identity,
        status: "infrastructure-failure",
        durationMs: 0,
        initDurationMs: 0,
        message: "Execution halted due to prior infrastructure/cleanup failure.",
        source: { file: item.identity.canonicalFile },
        stdout: "",
        stderr: "",
        outputTruncated: false,
      };
      outcomes.push(infraOutcome);
      options.onTestFinish?.(infraOutcome);
      continue;
    }
    if (options.signal?.aborted || abortedByCancellation) {
      abortedByCancellation = true;
      const cancelledOutcome: NativeTestOutcome = {
        identity: item.identity,
        status: "cancelled",
        durationMs: 0,
        initDurationMs: 0,
        message: "Execution cancelled before test start.",
        source: { file: item.identity.canonicalFile },
        stdout: "",
        stderr: "",
        outputTruncated: false,
      };
      outcomes.push(cancelledOutcome);
      options.onTestFinish?.(cancelledOutcome);
      continue;
    }
    if (suiteDeadline?.expired()) {
      const timeoutOutcome: NativeTestOutcome = {
        identity: item.identity,
        status: "timeout",
        durationMs: 0,
        initDurationMs: 0,
        message: "Suite-wide deadline exceeded before test start.",
        source: { file: item.identity.canonicalFile },
        stdout: "",
        stderr: "",
        outputTruncated: false,
      };
      outcomes.push(timeoutOutcome);
      options.onTestFinish?.(timeoutOutcome);
      continue;
    }
    if (item.missing) {
      const missingOutcome: NativeTestOutcome = {
        identity: item.identity,
        status: "missing",
        durationMs: 0,
        initDurationMs: 0,
        message: `Test '${item.identity.testName}' was not registered in any discovered test file.`,
        stdout: "",
        stderr: "",
        outputTruncated: false,
      };
      outcomes.push(missingOutcome);
      options.onTestFinish?.(missingOutcome);
      continue;
    }

    // Detect stale plan (source modified or deleted between inventory and execution)
    if (item.sourceSha256.length > 0) {
      const currentSha = sha256File(item.identity.canonicalFile);
      if (currentSha !== item.sourceSha256) {
        const staleOutcome: NativeTestOutcome = {
          identity: item.identity,
          status: "stale-plan",
          durationMs: 0,
          initDurationMs: 0,
          message:
            currentSha === undefined
              ? `Test file '${item.identity.relativeFile}' no longer exists.`
              : `Test file '${item.identity.relativeFile}' changed since inventory (stale execution plan).`,
          source: { file: item.identity.canonicalFile },
          stdout: "",
          stderr: "",
          outputTruncated: false,
        };
        outcomes.push(staleOutcome);
        options.onTestFinish?.(staleOutcome);
        continue;
      }
    }

    options.onTestStart?.(item);
    const effectiveTimeouts = clampTimeoutsToDeadline(options.timeouts, suiteDeadline);
    const raw = await runTestProtocolRequest(
      {
        op: "runTest",
        rootDir: item.identity.workspaceRoot,
        entryFile: item.identity.canonicalFile,
        mode: item.mode,
        testName: item.identity.testName,
      },
      {
        runtime: options.runtime,
        timeouts: effectiveTimeouts,
        signal: options.signal,
        onOutput: (stream, text) => options.onOutput?.(item, stream, text),
      },
      adapter,
      resolveExecutable
    );

    let outcome: NativeTestOutcome;
    if (raw.protocolError) {
      if (raw.protocolError.status === "cancelled") {
        abortedByCancellation = true;
      }
      if (raw.protocolError.cleanupError) {
        abortedByInfrastructure = true;
      }
      outcome = {
        identity: item.identity,
        status: raw.protocolError.status,
        durationMs: 0,
        initDurationMs: raw.initDurationMs ?? 0,
        message: raw.protocolError.message,
        cleanupError: raw.protocolError.cleanupError,
        source: { file: item.identity.canonicalFile },
        stdout: raw.stdout,
        stderr: raw.stderr,
        outputTruncated: raw.outputTruncated,
      };
    } else if (raw.errorFrame) {
      outcome = {
        identity: item.identity,
        status: raw.errorFrame.code === "LOAD_ERROR" ? "load-error" : "infrastructure-failure",
        durationMs: 0,
        initDurationMs: raw.errorFrame.initDurationMs ?? 0,
        message: raw.errorFrame.message,
        source: raw.errorFrame.source ?? { file: item.identity.canonicalFile },
        stdout: raw.stdout,
        stderr: raw.stderr,
        outputTruncated: raw.outputTruncated,
      };
    } else if (raw.terminalResult) {
      const actualIdx = raw.terminalResult.registrationIndex ?? raw.startedRegistrationIndex;
      if (
        item.registrationIndex !== undefined &&
        actualIdx !== undefined &&
        actualIdx !== item.registrationIndex
      ) {
        outcome = {
          identity: item.identity,
          status: "stale-plan",
          durationMs: raw.terminalResult.durationMs,
          initDurationMs: raw.terminalResult.initDurationMs,
          message: `Registration index mismatch for '${item.identity.testName}': planned ${item.registrationIndex}, runtime reported ${actualIdx}.`,
          source: raw.terminalResult.source ?? { file: item.identity.canonicalFile },
          registrationIndex: actualIdx,
          stdout: raw.stdout,
          stderr: raw.stderr,
          outputTruncated: raw.outputTruncated,
        };
      } else {
        if (raw.terminalResult.status === "cancelled") {
          abortedByCancellation = true;
        }
        outcome = {
          identity: item.identity,
          status: raw.terminalResult.status,
          durationMs: raw.terminalResult.durationMs,
          initDurationMs: raw.terminalResult.initDurationMs,
          message: raw.terminalResult.message,
          expected: raw.terminalResult.expected,
          actual: raw.terminalResult.actual,
          expectedTruncated: raw.terminalResult.expectedTruncated,
          actualTruncated: raw.terminalResult.actualTruncated,
          source: raw.terminalResult.source ?? { file: item.identity.canonicalFile },
          registrationIndex: actualIdx,
          stdout: raw.stdout,
          stderr: raw.stderr,
          outputTruncated: raw.outputTruncated,
        };
      }
    } else {
      outcome = {
        identity: item.identity,
        status: "infrastructure-failure",
        durationMs: 0,
        initDurationMs: 0,
        message: "Missing terminal testResult.",
        source: { file: item.identity.canonicalFile },
        stdout: raw.stdout,
        stderr: raw.stderr,
        outputTruncated: raw.outputTruncated,
      };
    }

    const bounded = enforceAggregateOutcomeOutput(outcome, maxSuiteOutputBytes - retainedOutputBytes);
    retainedOutputBytes += bounded.bytesUsed;
    outcomes.push(bounded.outcome);
    options.onTestFinish?.(bounded.outcome);
  }

  return {
    planId: plan.planId,
    workspaceRoot: plan.workspaceRoot,
    protocolVersion: NATIVE_TEST_PROTOCOL_VERSION,
    runtime: caps,
    outcomes,
    summary: summarizeNativeOutcomes(outcomes, Date.now() - suiteStart),
    abortedByCancellation,
    abortedByInfrastructure,
  };
}
