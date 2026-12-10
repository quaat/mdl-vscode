import * as crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import { StringDecoder } from "node:string_decoder";
import {
  buildSafeSpawnEnv,
  defaultProcessAdapter,
  resolveTrustedExecutable,
  sliceUtf8Safe,
} from "./runner";
import { ExecutionMode, ProcessAdapter, RuntimeConfig } from "./types";

export const NATIVE_TEST_PROTOCOL_VERSION = "1.0";
export const MAX_TEST_PROTOCOL_HEADER_BYTES = 16 * 1024;
export const MAX_TEST_PROTOCOL_FRAME_BYTES = 4 * 1024 * 1024;
export const MAX_AGGREGATE_PROTOCOL_BYTES = 8 * 1024 * 1024;
export const MAX_AGGREGATE_OUTPUT_BYTES = 256 * 1024;
export const MAX_REQUEST_ID_LENGTH = 32;

export const MIN_TIMEOUT_MS = 1;
export const MAX_TIMEOUT_MS = 3_600_000;

export const DEFAULT_NATIVE_INIT_TIMEOUT_MS = 15_000;
export const DEFAULT_NATIVE_TEST_TIMEOUT_MS = 30_000;
export const DEFAULT_NATIVE_OVERALL_TIMEOUT_MS = 60_000;
export const DEFAULT_NATIVE_CLEANUP_TIMEOUT_MS = 5_000;

export type NativeTestOutcomeStatus =
  | "passed"
  | "failed"
  | "skipped"
  | "mdl-error"
  | "host-error"
  | "quit"
  | "load-error"
  | "missing"
  | "timeout"
  | "cancelled"
  | "stale-plan"
  | "discovery-failure"
  | "infrastructure-failure";

const RUNTIME_TERMINAL_STATUSES = new Set<string>([
  "passed",
  "failed",
  "skipped",
  "mdl-error",
  "host-error",
  "quit",
  "load-error",
  "missing",
  "cancelled",
]);

export interface NativeTestSourceAttribution {
  file: string;
  line?: number;
  column?: number;
}

export interface MonotonicSuiteDeadline {
  readonly startMs: number;
  readonly timeoutMs: number;
  readonly deadlineMs: number;
  remainingMs(): number;
  expired(): boolean;
}

export function createMonotonicDeadline(timeoutMs: number): MonotonicSuiteDeadline {
  const validTimeoutMs = validateTimeoutMs(timeoutMs, 60_000, "suite");
  const startMs = performance.now();
  const deadlineMs = startMs + validTimeoutMs;
  return {
    startMs,
    timeoutMs: validTimeoutMs,
    deadlineMs,
    remainingMs(): number {
      return Math.max(0, deadlineMs - performance.now());
    },
    expired(): boolean {
      return performance.now() >= deadlineMs;
    },
  };
}

export interface NativeProtocolTimeouts {
  initTimeoutMs?: number;
  testTimeoutMs?: number;
  overallTimeoutMs?: number;
  cleanupTimeoutMs?: number;
  suiteTimeoutMs?: number;
  suiteDeadline?: MonotonicSuiteDeadline;
}

export function validateTimeoutMs(value: number | undefined, defaultMs: number, label: string): number {
  const effective = value === undefined ? defaultMs : value;
  if (
    typeof effective !== "number" ||
    !Number.isFinite(effective) ||
    !Number.isInteger(effective) ||
    effective < MIN_TIMEOUT_MS ||
    effective > MAX_TIMEOUT_MS
  ) {
    throw new Error(
      `Invalid ${label} timeout '${String(effective)}': expected integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} ms.`
    );
  }
  return effective;
}

let requestSeq = 0;

export function nextBoundedRequestId(): string {
  requestSeq = (requestSeq + 1) % 0xffffff;
  const rand = crypto.randomBytes(2).toString("hex");
  const id = `t-${requestSeq.toString(36)}-${rand}`;
  return id.length <= MAX_REQUEST_ID_LENGTH ? id : id.slice(0, MAX_REQUEST_ID_LENGTH);
}

export function encodeTestProtocolFrame(obj: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  const header = Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, "utf8");
  return Buffer.concat([header, payload]);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function isNonNegFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

function parseStrictSourceAttribution(
  raw: unknown,
  fallbackFile: string
): { ok: true; value: NativeTestSourceAttribution } | { ok: false; reason: string } {
  if (raw === undefined) {
    return { ok: true, value: { file: fallbackFile } };
  }
  if (typeof raw === "string") {
    if (raw.length === 0) return { ok: false, reason: "Source attribution string must be non-empty." };
    return { ok: true, value: { file: raw } };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, reason: "Source attribution must be an object or non-empty string." };
  }
  let file = fallbackFile;
  if (raw.file !== undefined) {
    if (typeof raw.file !== "string" || raw.file.length === 0) {
      return { ok: false, reason: "Source attribution 'file' must be a non-empty string." };
    }
    file = raw.file;
  }
  const res: NativeTestSourceAttribution = { file };
  if (raw.line !== undefined) {
    if (typeof raw.line !== "number" || !Number.isInteger(raw.line) || raw.line < 1) {
      return { ok: false, reason: "Source attribution 'line' must be a positive integer." };
    }
    res.line = raw.line;
  }
  if (raw.column !== undefined) {
    if (typeof raw.column !== "number" || !Number.isInteger(raw.column) || raw.column < 1) {
      return { ok: false, reason: "Source attribution 'column' must be a positive integer." };
    }
    res.column = raw.column;
  }
  return { ok: true, value: res };
}

function decodeStrictUtf8(buf: Buffer): string | undefined {
  const dec = new TextDecoder("utf-8", { fatal: true });
  try {
    return dec.decode(buf);
  } catch {
    return undefined;
  }
}

export interface RawProtocolRunResult {
  protocolError?: {
    status: "timeout" | "cancelled" | "infrastructure-failure";
    message: string;
    cleanupError?: string;
  };
  readyProtocolVersion?: string;
  testStartedSeen: boolean;
  startedRegistrationIndex?: number;
  inventory?: Array<{ name: string; registrationIndex: number; source: string }>;
  initDurationMs?: number;
  terminalResult?: {
    status: NativeTestOutcomeStatus;
    durationMs: number;
    initDurationMs: number;
    message?: string;
    expected?: string;
    actual?: string;
    expectedTruncated?: boolean;
    actualTruncated?: boolean;
    source?: NativeTestSourceAttribution;
    registrationIndex?: number;
    outputTruncated?: boolean;
  };
  errorFrame?: {
    code: string;
    status?: string;
    message: string;
    source?: NativeTestSourceAttribution;
    initDurationMs?: number;
  };
  stdout: string;
  stderr: string;
  outputTruncated: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
}

export async function runTestProtocolRequest(
  request: {
    op: "listTests" | "runTest";
    rootDir: string;
    entryFile: string;
    mode?: ExecutionMode;
    testName?: string;
  },
  options: {
    runtime?: RuntimeConfig;
    timeouts?: NativeProtocolTimeouts;
    signal?: AbortSignal;
    onOutput?: (stream: "stdout" | "stderr", text: string) => void;
    onTestStarted?: (info?: { registrationIndex?: number }) => void;
  } = {},
  adapter: ProcessAdapter = defaultProcessAdapter,
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
): Promise<RawProtocolRunResult> {
  let initTimeoutMs: number;
  let testTimeoutMs: number;
  let overallTimeoutMs: number;
  let cleanupTimeoutMs: number;
  try {
    initTimeoutMs = validateTimeoutMs(options.timeouts?.initTimeoutMs, DEFAULT_NATIVE_INIT_TIMEOUT_MS, "init");
    testTimeoutMs = validateTimeoutMs(options.timeouts?.testTimeoutMs, DEFAULT_NATIVE_TEST_TIMEOUT_MS, "test");
    overallTimeoutMs = validateTimeoutMs(
      options.timeouts?.overallTimeoutMs,
      DEFAULT_NATIVE_OVERALL_TIMEOUT_MS,
      "overall"
    );
    cleanupTimeoutMs = validateTimeoutMs(
      options.timeouts?.cleanupTimeoutMs,
      DEFAULT_NATIVE_CLEANUP_TIMEOUT_MS,
      "cleanup"
    );
  } catch (err) {
    return {
      protocolError: {
        status: "infrastructure-failure",
        message: err instanceof Error ? err.message : String(err),
      },
      testStartedSeen: false,
      stdout: "",
      stderr: "",
      outputTruncated: false,
      exitCode: null,
      signal: null,
    };
  }

  if (options.signal?.aborted) {
    return {
      protocolError: { status: "cancelled", message: "Test execution cancelled before start." },
      testStartedSeen: false,
      stdout: "",
      stderr: "",
      outputTruncated: false,
      exitCode: null,
      signal: null,
    };
  }

  let racketPath: string;
  try {
    racketPath = resolveExecutable(options.runtime?.racketPath);
  } catch (err) {
    return {
      protocolError: {
        status: "infrastructure-failure",
        message: err instanceof Error ? err.message : String(err),
      },
      testStartedSeen: false,
      stdout: "",
      stderr: "",
      outputTruncated: false,
      exitCode: null,
      signal: null,
    };
  }

  const reqId = nextBoundedRequestId();
  const args: string[] = [];
  if (options.runtime?.mdlRacketPath) {
    args.push("-S", options.runtime.mdlRacketPath);
  }
  args.push("-l", "mdl/test-protocol");

  const env = buildSafeSpawnEnv(options.runtime?.env);
  const handle = adapter.spawn(racketPath, args, {
    cwd: request.rootDir,
    env,
    detached: process.platform !== "win32",
  });

  return await new Promise<RawProtocolRunResult>((resolve) => {
    let settled = false;
    let exited = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;

    let buf = Buffer.alloc(0);
    let aggregateProtocolBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let aggregateOutputBytes = 0;
    let outputTruncated = false;

    let readySeen = false;
    let readyProtocolVersion: string | undefined;
    let testStartedSeen = false;
    let startedRegistrationIndex: number | undefined;
    let terminalSeen = false;
    let inventory: Array<{ name: string; registrationIndex: number; source: string }> | undefined;
    let initDurationMs: number | undefined;
    let terminalResult: RawProtocolRunResult["terminalResult"];
    let errorFrame: RawProtocolRunResult["errorFrame"];
    let protocolFailure: RawProtocolRunResult["protocolError"];
    let cleanupPromise: Promise<string | undefined> | undefined;

    let initTimer: NodeJS.Timeout | undefined;
    let testTimer: NodeJS.Timeout | undefined;
    let overallTimer: NodeJS.Timeout | undefined;

    const clearTimers = (): void => {
      if (initTimer) clearTimeout(initTimer);
      if (testTimer) clearTimeout(testTimer);
      if (overallTimer) clearTimeout(overallTimer);
      initTimer = undefined;
      testTimer = undefined;
      overallTimer = undefined;
    };

    const appendOutput = (stream: "stdout" | "stderr", text: string): void => {
      const b = Buffer.from(text, "utf8");
      const remaining = Math.max(0, MAX_AGGREGATE_OUTPUT_BYTES - aggregateOutputBytes);
      if (remaining <= 0) {
        outputTruncated = true;
        return;
      }
      if (b.length <= remaining) {
        aggregateOutputBytes += b.length;
        if (stream === "stdout") stdoutChunks.push(b);
        else stderrChunks.push(b);
        options.onOutput?.(stream, text);
      } else {
        const sliced = sliceUtf8Safe(b, remaining);
        aggregateOutputBytes += sliced.length;
        outputTruncated = true;
        if (sliced.length > 0) {
          if (stream === "stdout") stdoutChunks.push(sliced);
          else stderrChunks.push(sliced);
          options.onOutput?.(stream, sliced.toString("utf8"));
        }
      }
    };

    const terminateTree = (): Promise<string | undefined> => {
      if (cleanupPromise) return cleanupPromise;
      if (exited) return Promise.resolve(undefined);

      let resolveCleanup!: (errMsg?: string) => void;
      cleanupPromise = new Promise<string | undefined>((res) => {
        resolveCleanup = res;
      });

      let done = false;
      let recordedKillErr: string | undefined;
      const finishCleanup = (errMsg?: string): void => {
        if (done) return;
        done = true;
        clearTimeout(deadlineTimer);
        resolveCleanup(errMsg);
      };

      const deadlineTimer = setTimeout(() => {
        const timeoutMsg = `Process tree termination timed out after ${cleanupTimeoutMs}ms (exited=${String(exited)}).`;
        finishCleanup(recordedKillErr ? `${recordedKillErr}; ${timeoutMsg}` : timeoutMsg);
      }, cleanupTimeoutMs);

      const pid = handle.pid;
      const killPromise =
        pid !== undefined
          ? adapter.killProcessTree(pid, "SIGKILL").catch((e) => (e instanceof Error ? e.message : String(e)))
          : Promise.resolve().then(() => {
              handle.kill("SIGKILL");
              return undefined;
            });
      void killPromise.then((e) => {
        if (typeof e === "string" && e.length > 0) recordedKillErr = e;
      });

      const waitExit = new Promise<string | undefined>((resExit) => {
        if (exited) {
          resExit(undefined);
          return;
        }
        handle.onExit(() => resExit(undefined));
        handle.onError(() => resExit(undefined));
      });

      void Promise.all([killPromise, waitExit]).then(([killErr, waitErr]) => {
        if (typeof killErr === "string" && killErr.length > 0) {
          finishCleanup(killErr);
        } else {
          finishCleanup(waitErr);
        }
      });

      return cleanupPromise;
    };

    const resolveNow = (): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      options.signal?.removeEventListener("abort", onAbort);

      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");

      if (protocolFailure) {
        resolve({
          protocolError: protocolFailure,
          readyProtocolVersion,
          testStartedSeen,
          startedRegistrationIndex,
          inventory,
          initDurationMs,
          terminalResult,
          errorFrame,
          stdout,
          stderr,
          outputTruncated,
          exitCode,
          signal: exitSignal,
        });
        return;
      }

      if (buf.length > 0) {
        resolve({
          protocolError: {
            status: "infrastructure-failure",
            message: "Unexpected EOF with incomplete protocol frame on stdout.",
          },
          readyProtocolVersion,
          testStartedSeen,
          startedRegistrationIndex,
          inventory,
          initDurationMs,
          stdout,
          stderr,
          outputTruncated,
          exitCode,
          signal: exitSignal,
        });
        return;
      }

      if (!readySeen) {
        resolve({
          protocolError: {
            status: "infrastructure-failure",
            message: "Runtime exited before emitting 'ready' frame.",
          },
          testStartedSeen,
          stdout,
          stderr,
          outputTruncated,
          exitCode,
          signal: exitSignal,
        });
        return;
      }

      if (request.op === "listTests") {
        if (!inventory && !errorFrame) {
          resolve({
            protocolError: {
              status: "infrastructure-failure",
              message: "Runtime exited without emitting 'testInventory' or 'error' frame.",
            },
            readyProtocolVersion,
            testStartedSeen,
            stdout,
            stderr,
            outputTruncated,
            exitCode,
            signal: exitSignal,
          });
          return;
        }
        if (inventory && (exitCode !== 0 || exitSignal !== null)) {
          resolve({
            protocolError: {
              status: "infrastructure-failure",
              message: `Contradictory outcome: listTests emitted inventory but exited with code=${String(exitCode)}, signal=${String(exitSignal)}.`,
            },
            readyProtocolVersion,
            testStartedSeen,
            stdout,
            stderr,
            outputTruncated,
            exitCode,
            signal: exitSignal,
          });
          return;
        }
      } else if (request.op === "runTest") {
        if (!terminalResult && !errorFrame) {
          resolve({
            protocolError: {
              status: "infrastructure-failure",
              message: "Runtime exited without emitting terminal 'testResult' or 'error' frame.",
            },
            readyProtocolVersion,
            testStartedSeen,
            startedRegistrationIndex,
            stdout,
            stderr,
            outputTruncated,
            exitCode,
            signal: exitSignal,
          });
          return;
        }
        if (terminalResult && (exitCode !== 0 || exitSignal !== null)) {
          resolve({
            protocolError: {
              status: "infrastructure-failure",
              message: `Contradictory outcome: terminal status '${terminalResult.status}' followed by code=${String(exitCode)}, signal=${String(exitSignal)}.`,
            },
            readyProtocolVersion,
            testStartedSeen,
            startedRegistrationIndex,
            stdout,
            stderr,
            outputTruncated,
            exitCode,
            signal: exitSignal,
          });
          return;
        }
      }

      resolve({
        readyProtocolVersion,
        testStartedSeen,
        startedRegistrationIndex,
        inventory,
        initDurationMs,
        terminalResult,
        errorFrame,
        stdout,
        stderr,
        outputTruncated,
        exitCode,
        signal: exitSignal,
      });
    };

    const finalize = (): void => {
      if (settled) return;
      if (cleanupPromise) {
        void cleanupPromise.then((cleanupError) => {
          if (cleanupError && protocolFailure && !protocolFailure.cleanupError) {
            protocolFailure.cleanupError = cleanupError;
          }
          resolveNow();
        });
        return;
      }
      resolveNow();
    };

    const failAndKill = (status: "timeout" | "cancelled" | "infrastructure-failure", message: string): void => {
      if (protocolFailure || settled) return;
      clearTimers();
      protocolFailure = { status, message };
      void terminateTree().then((cleanupError) => {
        if (cleanupError && protocolFailure) {
          protocolFailure.cleanupError = cleanupError;
        }
        resolveNow();
      });
    };

    const onAbort = (): void => {
      failAndKill("cancelled", "Test execution cancelled.");
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    initTimer = setTimeout(() => {
      failAndKill(
        "timeout",
        `Test initialization/registration exceeded ${initTimeoutMs}ms deadline before testStarted.`
      );
    }, initTimeoutMs);

    overallTimer = setTimeout(() => {
      failAndKill("timeout", `Subprocess overall lifecycle exceeded ${overallTimeoutMs}ms deadline.`);
    }, overallTimeoutMs);

    const handleFrame = (obj: unknown): void => {
      if (!isPlainObject(obj)) {
        failAndKill("infrastructure-failure", "Protocol frame payload must be a JSON object.");
        return;
      }
      const ev = obj.event;
      if (typeof ev !== "string" || ev.length === 0) {
        failAndKill("infrastructure-failure", "Protocol frame missing string 'event'.");
        return;
      }

      if (!readySeen) {
        if (ev !== "ready") {
          failAndKill("infrastructure-failure", `Expected 'ready' as first frame, got '${ev}'.`);
          return;
        }
        if (obj.protocolVersion !== NATIVE_TEST_PROTOCOL_VERSION) {
          failAndKill(
            "infrastructure-failure",
            `Incompatible test protocol version '${String(obj.protocolVersion)}' (expected '${NATIVE_TEST_PROTOCOL_VERSION}').`
          );
          return;
        }
        readySeen = true;
        readyProtocolVersion = NATIVE_TEST_PROTOCOL_VERSION;
        return;
      }

      if (terminalSeen) {
        failAndKill("infrastructure-failure", `Unexpected protocol event '${ev}' after terminal frame.`);
        return;
      }

      if (ev === "output") {
        if (obj.requestId !== reqId) {
          failAndKill("infrastructure-failure", "Mismatched requestId on 'output' frame.");
          return;
        }
        if ((obj.stream !== "stdout" && obj.stream !== "stderr") || typeof obj.text !== "string") {
          failAndKill("infrastructure-failure", "Malformed 'output' frame.");
          return;
        }
        if (obj.truncated !== undefined && typeof obj.truncated !== "boolean") {
          failAndKill("infrastructure-failure", "Malformed 'output.truncated' field.");
          return;
        }
        if (obj.truncated === true) outputTruncated = true;
        appendOutput(obj.stream, obj.text);
        return;
      }

      if (ev === "error") {
        if (obj.requestId !== undefined && obj.requestId !== reqId) {
          failAndKill("infrastructure-failure", "Mismatched requestId on 'error' frame.");
          return;
        }
        if (typeof obj.code !== "string" || obj.code.length === 0) {
          failAndKill("infrastructure-failure", "Malformed 'error.code' field.");
          return;
        }
        if (typeof obj.message !== "string") {
          failAndKill("infrastructure-failure", "Malformed 'error.message' field.");
          return;
        }
        if (obj.initDurationMs !== undefined && !isNonNegFiniteNumber(obj.initDurationMs)) {
          failAndKill("infrastructure-failure", "Malformed 'error.initDurationMs' field.");
          return;
        }
        const parsedSource = parseStrictSourceAttribution(obj.source ?? obj, request.entryFile);
        if (!parsedSource.ok) {
          failAndKill("infrastructure-failure", `Malformed 'error' source attribution: ${parsedSource.reason}`);
          return;
        }
        terminalSeen = true;
        errorFrame = {
          code: obj.code,
          status: typeof obj.status === "string" ? obj.status : undefined,
          message: obj.message,
          source: parsedSource.value,
          initDurationMs: obj.initDurationMs,
        };
        if (obj.outputTruncated === true) outputTruncated = true;
        return;
      }

      if (ev === "testInventory") {
        if (request.op !== "listTests" || obj.requestId !== reqId) {
          failAndKill("infrastructure-failure", "Unexpected or mismatched 'testInventory' frame.");
          return;
        }
        if (!Array.isArray(obj.tests)) {
          failAndKill("infrastructure-failure", "Malformed 'testInventory.tests' array.");
          return;
        }
        if (obj.initDurationMs !== undefined && !isNonNegFiniteNumber(obj.initDurationMs)) {
          failAndKill("infrastructure-failure", "Malformed 'testInventory.initDurationMs' field.");
          return;
        }
        const parsedTests: Array<{ name: string; registrationIndex: number; source: string }> = [];
        for (const item of obj.tests) {
          if (
            !isPlainObject(item) ||
            typeof item.name !== "string" ||
            item.name.length === 0 ||
            !isNonNegInt(item.registrationIndex) ||
            typeof item.source !== "string" ||
            item.source.length === 0
          ) {
            failAndKill("infrastructure-failure", "Malformed entry inside 'testInventory.tests'.");
            return;
          }
          parsedTests.push({
            name: item.name,
            registrationIndex: item.registrationIndex,
            source: item.source,
          });
        }
        terminalSeen = true;
        inventory = parsedTests;
        initDurationMs = obj.initDurationMs ?? 0;
        if (obj.outputTruncated === true) outputTruncated = true;
        return;
      }

      if (ev === "testStarted") {
        if (request.op !== "runTest" || obj.requestId !== reqId || !isPlainObject(obj.test)) {
          failAndKill("infrastructure-failure", "Unexpected or mismatched 'testStarted' frame.");
          return;
        }
        if (obj.test.name !== request.testName) {
          failAndKill(
            "infrastructure-failure",
            `Mismatched test identity on 'testStarted': expected '${String(request.testName)}', got '${String(obj.test.name)}'.`
          );
          return;
        }
        if (obj.test.registrationIndex !== undefined && !isNonNegInt(obj.test.registrationIndex)) {
          failAndKill("infrastructure-failure", "Malformed 'testStarted.test.registrationIndex' field.");
          return;
        }
        if (testStartedSeen) {
          failAndKill("infrastructure-failure", "Duplicate 'testStarted' frame.");
          return;
        }
        testStartedSeen = true;
        startedRegistrationIndex = obj.test.registrationIndex;
        if (initTimer) {
          clearTimeout(initTimer);
          initTimer = undefined;
        }
        testTimer = setTimeout(() => {
          failAndKill("timeout", `Selected test '${String(request.testName)}' exceeded ${testTimeoutMs}ms deadline.`);
        }, testTimeoutMs);
        options.onTestStarted?.({ registrationIndex: startedRegistrationIndex });
        return;
      }

      if (ev === "testResult") {
        if (request.op !== "runTest" || obj.requestId !== reqId || !isPlainObject(obj.test)) {
          failAndKill("infrastructure-failure", "Unexpected or mismatched 'testResult' frame.");
          return;
        }
        if (obj.test.name !== request.testName) {
          failAndKill(
            "infrastructure-failure",
            `Mismatched test identity on 'testResult': expected '${String(request.testName)}', got '${String(obj.test.name)}'.`
          );
          return;
        }
        if (obj.test.registrationIndex !== undefined && !isNonNegInt(obj.test.registrationIndex)) {
          failAndKill("infrastructure-failure", "Malformed 'testResult.test.registrationIndex' field.");
          return;
        }
        const statusStr = obj.status;
        if (typeof statusStr !== "string" || !RUNTIME_TERMINAL_STATUSES.has(statusStr)) {
          failAndKill("infrastructure-failure", `Unknown terminal testResult status '${String(statusStr)}'.`);
          return;
        }
        if (
          (statusStr === "passed" || statusStr === "failed" || statusStr === "skipped") &&
          !testStartedSeen
        ) {
          failAndKill("infrastructure-failure", `Terminal status '${statusStr}' arrived without 'testStarted'.`);
          return;
        }
        if (!isNonNegFiniteNumber(obj.durationMs)) {
          failAndKill("infrastructure-failure", "Malformed or missing 'testResult.durationMs' field.");
          return;
        }
        if (!isNonNegFiniteNumber(obj.initDurationMs)) {
          failAndKill("infrastructure-failure", "Malformed or missing 'testResult.initDurationMs' field.");
          return;
        }
        const parsedSource = parseStrictSourceAttribution(obj.source, request.entryFile);
        if (!parsedSource.ok) {
          failAndKill("infrastructure-failure", `Malformed 'testResult.source': ${parsedSource.reason}`);
          return;
        }
        terminalSeen = true;
        if (initTimer) {
          clearTimeout(initTimer);
          initTimer = undefined;
        }
        if (testTimer) {
          clearTimeout(testTimer);
          testTimer = undefined;
        }
        if (obj.outputTruncated === true) outputTruncated = true;
        terminalResult = {
          status: statusStr as NativeTestOutcomeStatus,
          durationMs: obj.durationMs,
          initDurationMs: obj.initDurationMs,
          message: typeof obj.message === "string" ? obj.message : undefined,
          expected: typeof obj.expected === "string" ? obj.expected : undefined,
          actual: typeof obj.actual === "string" ? obj.actual : undefined,
          expectedTruncated: obj.expectedTruncated === true,
          actualTruncated: obj.actualTruncated === true,
          source: parsedSource.value,
          registrationIndex: obj.test.registrationIndex,
          outputTruncated: obj.outputTruncated === true,
        };
        return;
      }

      failAndKill("infrastructure-failure", `Unknown protocol event '${ev}'.`);
    };

    const parseBuffer = (): void => {
      while (!protocolFailure && !settled) {
        const sep = buf.indexOf("\r\n\r\n");
        if (sep === -1) {
          if (buf.length > MAX_TEST_PROTOCOL_HEADER_BYTES) {
            failAndKill(
              "infrastructure-failure",
              `Protocol header exceeds ${MAX_TEST_PROTOCOL_HEADER_BYTES}-byte limit.`
            );
          }
          return;
        }
        if (sep > MAX_TEST_PROTOCOL_HEADER_BYTES) {
          failAndKill(
            "infrastructure-failure",
            `Protocol header exceeds ${MAX_TEST_PROTOCOL_HEADER_BYTES}-byte limit.`
          );
          return;
        }
        const hdrStr = decodeStrictUtf8(buf.subarray(0, sep));
        if (hdrStr === undefined) {
          failAndKill("infrastructure-failure", "Invalid UTF-8 in protocol header.");
          return;
        }
        const m = /^Content-Length:\s*([0-9]+)\s*$/.exec(hdrStr.trim());
        if (!m) {
          failAndKill("infrastructure-failure", "Missing or invalid Content-Length header.");
          return;
        }
        const bodyLen = Number(m[1]);
        if (!Number.isSafeInteger(bodyLen) || bodyLen < 0 || bodyLen > MAX_TEST_PROTOCOL_FRAME_BYTES) {
          failAndKill(
            "infrastructure-failure",
            `Protocol frame size ${String(bodyLen)} exceeds ${MAX_TEST_PROTOCOL_FRAME_BYTES}-byte limit.`
          );
          return;
        }
        const totalFrameLen = sep + 4 + bodyLen;
        if (aggregateProtocolBytes + totalFrameLen > MAX_AGGREGATE_PROTOCOL_BYTES) {
          failAndKill(
            "infrastructure-failure",
            `Aggregate incoming protocol bytes exceeded ${MAX_AGGREGATE_PROTOCOL_BYTES}-byte budget.`
          );
          return;
        }
        if (buf.length < totalFrameLen) return;
        aggregateProtocolBytes += totalFrameLen;

        const bodyBuf = buf.subarray(sep + 4, totalFrameLen);
        buf = buf.subarray(totalFrameLen);
        const bodyStr = decodeStrictUtf8(bodyBuf);
        if (bodyStr === undefined) {
          failAndKill("infrastructure-failure", "Invalid UTF-8 in protocol frame body.");
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyStr);
        } catch (err) {
          failAndKill(
            "infrastructure-failure",
            `Malformed JSON frame: ${err instanceof Error ? err.message : String(err)}`
          );
          return;
        }
        handleFrame(parsed);
      }
    };

    const stderrDecoder = new StringDecoder("utf8");

    handle.onStdout((chunk) => {
      if (protocolFailure || settled) return;
      buf = Buffer.concat([buf, chunk]);
      parseBuffer();
    });

    handle.onStderr((chunk) => {
      if (protocolFailure || settled) return;
      const text = stderrDecoder.write(chunk);
      if (text.length > 0) appendOutput("stderr", text);
    });

    handle.onError((err) => {
      exited = true;
      failAndKill(
        "infrastructure-failure",
        `Failed to spawn MDL test runtime: ${err instanceof Error ? err.message : String(err)}`
      );
    });

    handle.onExit((code, sig) => {
      exited = true;
      exitCode = code;
      exitSignal = sig;
      const tail = stderrDecoder.end();
      if (tail.length > 0 && !protocolFailure && !settled) {
        appendOutput("stderr", tail);
      }
      finalize();
    });

    const reqPayload: Record<string, unknown> = {
      requestId: reqId,
      op: request.op,
      rootDir: request.rootDir,
      entryFile: request.entryFile,
    };
    if (request.mode) reqPayload.mode = request.mode;
    if (request.testName !== undefined) reqPayload.testName = request.testName;

    try {
      handle.writeStdin(encodeTestProtocolFrame(reqPayload).toString("utf8"));
      handle.endStdin();
    } catch (err) {
      failAndKill(
        "infrastructure-failure",
        `Failed to write protocol request: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  });
}
