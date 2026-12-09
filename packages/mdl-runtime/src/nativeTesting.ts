import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { probeRuntime } from "./discovery";
import {
  buildSafeSpawnEnv,
  defaultProcessAdapter,
  resolveTrustedExecutable,
  sliceUtf8Safe,
} from "./runner";
import { discoverTestsStaticDetailed } from "./testing";
import {
  ExecutionMode,
  ProcessAdapter,
  RuntimeCapabilities,
  RuntimeConfig,
  TestCaseInfo,
} from "./types";

export const NATIVE_TEST_PROTOCOL_VERSION = "1.0";
export const MAX_TEST_PROTOCOL_HEADER_BYTES = 16 * 1024;
export const MAX_TEST_PROTOCOL_FRAME_BYTES = 4 * 1024 * 1024;
export const MAX_AGGREGATE_PROTOCOL_BYTES = 8 * 1024 * 1024;
export const MAX_AGGREGATE_OUTPUT_BYTES = 256 * 1024;
export const MAX_REQUEST_ID_LENGTH = 32;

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
]);

export interface NativeTestIdentity {
  workspaceRoot: string;
  canonicalFile: string;
  relativeFile: string;
  testName: string;
}

export function nativeTestIdentityKey(id: NativeTestIdentity): string {
  return JSON.stringify([id.workspaceRoot, id.canonicalFile, id.testName]);
}

export interface NativeTestSourceAttribution {
  file: string;
  line?: number;
  column?: number;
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
  registrationIndex?: number;
  cleanupError?: string;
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
  abortedByCancellation: boolean;
  abortedByInfrastructure: boolean;
}

export interface NativeProtocolTimeouts {
  initTimeoutMs?: number;
  testTimeoutMs?: number;
  overallTimeoutMs?: number;
  cleanupTimeoutMs?: number;
}

export interface NativeDiscoveryResult {
  file: string;
  relativeFile: string;
  initDurationMs: number;
  tests: NativeTestInventoryEntry[];
  staticOnlyCandidates: TestCaseInfo[];
  duplicateNames: string[];
  sourceSha256: string;
  error?: {
    status: NativeTestOutcomeStatus;
    message: string;
    source?: NativeTestSourceAttribution;
  };
}

let requestSeq = 0;

export function nextBoundedRequestId(): string {
  requestSeq = (requestSeq + 1) % 0xffffff;
  const rand = crypto.randomBytes(2).toString("hex");
  const id = `t-${requestSeq.toString(36)}-${rand}`;
  return id.length <= MAX_REQUEST_ID_LENGTH ? id : id.slice(0, MAX_REQUEST_ID_LENGTH);
}

export function sha256File(filePath: string): string | undefined {
  try {
    const content = fs.readFileSync(filePath);
    return crypto.createHash("sha256").update(content).digest("hex");
  } catch {
    return undefined;
  }
}

export function encodeTestProtocolFrame(obj: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  const header = Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, "utf8");
  return Buffer.concat([header, payload]);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function parseSourceAttribution(raw: unknown, fallbackFile: string): NativeTestSourceAttribution {
  if (typeof raw === "string" && raw.length > 0) {
    return { file: raw };
  }
  if (isPlainObject(raw)) {
    const file = typeof raw.file === "string" && raw.file.length > 0 ? raw.file : fallbackFile;
    const res: NativeTestSourceAttribution = { file };
    if (typeof raw.line === "number" && Number.isInteger(raw.line) && raw.line >= 1) {
      res.line = raw.line;
    }
    if (typeof raw.column === "number" && Number.isInteger(raw.column) && raw.column >= 1) {
      res.column = raw.column;
    }
    return res;
  }
  return { file: fallbackFile };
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
    onTestStarted?: () => void;
  } = {},
  adapter: ProcessAdapter = defaultProcessAdapter,
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
): Promise<RawProtocolRunResult> {
  const initTimeoutMs = options.timeouts?.initTimeoutMs ?? DEFAULT_NATIVE_INIT_TIMEOUT_MS;
  const testTimeoutMs = options.timeouts?.testTimeoutMs ?? DEFAULT_NATIVE_TEST_TIMEOUT_MS;
  const overallTimeoutMs = options.timeouts?.overallTimeoutMs ?? DEFAULT_NATIVE_OVERALL_TIMEOUT_MS;
  const cleanupTimeoutMs = options.timeouts?.cleanupTimeoutMs ?? DEFAULT_NATIVE_CLEANUP_TIMEOUT_MS;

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
    let stdoutChunks: Buffer[] = [];
    let stderrChunks: Buffer[] = [];
    let aggregateOutputBytes = 0;
    let outputTruncated = false;

    let readySeen = false;
    let readyProtocolVersion: string | undefined;
    let testStartedSeen = false;
    let terminalSeen = false;
    let inventory: Array<{ name: string; registrationIndex: number; source: string }> | undefined;
    let initDurationMs: number | undefined;
    let terminalResult: RawProtocolRunResult["terminalResult"];
    let errorFrame: RawProtocolRunResult["errorFrame"];
    let protocolFailure: RawProtocolRunResult["protocolError"];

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

    const terminateTree = async (): Promise<string | undefined> => {
      if (exited) return undefined;
      const pid = handle.pid;
      const killPromise =
        pid !== undefined
          ? adapter.killProcessTree(pid, "SIGKILL").catch((e) => (e instanceof Error ? e.message : String(e)))
          : Promise.resolve().then(() => {
              handle.kill("SIGKILL");
              return undefined;
            });

      const waitExit = new Promise<string | undefined>((res) => {
        if (exited) {
          res(undefined);
          return;
        }
        const t = setTimeout(() => {
          res(`Process tree termination timed out after ${cleanupTimeoutMs}ms.`);
        }, cleanupTimeoutMs);
        handle.onExit(() => {
          clearTimeout(t);
          res(undefined);
        });
      });

      const [killErr, waitErr] = await Promise.all([killPromise, waitExit]);
      if (typeof killErr === "string" && killErr.length > 0) return killErr;
      return waitErr;
    };

    const finalize = (): void => {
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
        if (inventory && exitCode !== 0) {
          resolve({
            protocolError: {
              status: "infrastructure-failure",
              message: `listTests emitted inventory but exited with code ${String(exitCode)}.`,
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
            stdout,
            stderr,
            outputTruncated,
            exitCode,
            signal: exitSignal,
          });
          return;
        }
        if (terminalResult && exitCode !== 0) {
          resolve({
            protocolError: {
              status: "infrastructure-failure",
              message: `Contradictory outcome: terminal status '${terminalResult.status}' followed by exit code ${String(exitCode)}.`,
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
      }

      resolve({
        readyProtocolVersion,
        testStartedSeen,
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

    const failAndKill = (status: "timeout" | "cancelled" | "infrastructure-failure", message: string): void => {
      if (protocolFailure || settled) return;
      clearTimers();
      protocolFailure = { status, message };
      void terminateTree().then((cleanupError) => {
        if (cleanupError && protocolFailure) {
          protocolFailure.cleanupError = cleanupError;
        }
        finalize();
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
      if (typeof ev !== "string") {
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

      if (ev === "output") {
        if (obj.requestId !== reqId) {
          failAndKill("infrastructure-failure", `Mismatched requestId on 'output' frame.`);
          return;
        }
        if ((obj.stream !== "stdout" && obj.stream !== "stderr") || typeof obj.text !== "string") {
          failAndKill("infrastructure-failure", "Malformed 'output' frame.");
          return;
        }
        if (obj.truncated === true) outputTruncated = true;
        appendOutput(obj.stream, obj.text);
        return;
      }

      if (ev === "error") {
        if (typeof obj.requestId === "string" && obj.requestId.length > 0 && obj.requestId !== reqId) {
          failAndKill("infrastructure-failure", "Mismatched requestId on 'error' frame.");
          return;
        }
        if (terminalSeen) {
          failAndKill("infrastructure-failure", "Duplicate terminal frame after completion.");
          return;
        }
        terminalSeen = true;
        const code = typeof obj.code === "string" ? obj.code : "PROTOCOL_ERROR";
        const message = typeof obj.message === "string" ? obj.message : "Unknown protocol error";
        errorFrame = {
          code,
          status: typeof obj.status === "string" ? obj.status : undefined,
          message,
          source: parseSourceAttribution(obj, request.entryFile),
          initDurationMs: typeof obj.initDurationMs === "number" ? obj.initDurationMs : undefined,
        };
        if (obj.outputTruncated === true) outputTruncated = true;
        return;
      }

      if (ev === "testInventory") {
        if (request.op !== "listTests" || obj.requestId !== reqId) {
          failAndKill("infrastructure-failure", "Unexpected or mismatched 'testInventory' frame.");
          return;
        }
        if (terminalSeen || !Array.isArray(obj.tests)) {
          failAndKill("infrastructure-failure", "Malformed or duplicate 'testInventory' frame.");
          return;
        }
        const parsedTests: Array<{ name: string; registrationIndex: number; source: string }> = [];
        for (const item of obj.tests) {
          if (
            !isPlainObject(item) ||
            typeof item.name !== "string" ||
            item.name.length === 0 ||
            typeof item.registrationIndex !== "number" ||
            typeof item.source !== "string"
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
        initDurationMs = typeof obj.initDurationMs === "number" ? obj.initDurationMs : 0;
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
        if (testStartedSeen || terminalSeen) {
          failAndKill("infrastructure-failure", "Duplicate or out-of-order 'testStarted' frame.");
          return;
        }
        testStartedSeen = true;
        if (initTimer) {
          clearTimeout(initTimer);
          initTimer = undefined;
        }
        testTimer = setTimeout(() => {
          failAndKill("timeout", `Selected test '${String(request.testName)}' exceeded ${testTimeoutMs}ms deadline.`);
        }, testTimeoutMs);
        options.onTestStarted?.();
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
        if (terminalSeen) {
          failAndKill("infrastructure-failure", "Duplicate 'testResult' frame.");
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
          durationMs: typeof obj.durationMs === "number" ? obj.durationMs : 0,
          initDurationMs: typeof obj.initDurationMs === "number" ? obj.initDurationMs : 0,
          message: typeof obj.message === "string" ? obj.message : undefined,
          expected: typeof obj.expected === "string" ? obj.expected : undefined,
          actual: typeof obj.actual === "string" ? obj.actual : undefined,
          expectedTruncated: obj.expectedTruncated === true,
          actualTruncated: obj.actualTruncated === true,
          source: parseSourceAttribution(obj.source, request.entryFile),
          registrationIndex:
            typeof obj.test.registrationIndex === "number" ? obj.test.registrationIndex : undefined,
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
    timeouts?: NativeProtocolTimeouts;
    signal?: AbortSignal;
  },
  adapter: ProcessAdapter = defaultProcessAdapter,
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
): Promise<NativeDiscoveryResult> {
  const canonicalRoot = path.resolve(options.workspaceRoot);
  const canonicalEntry = path.resolve(canonicalRoot, options.entryFile);
  const relativeFile = path.relative(canonicalRoot, canonicalEntry) || path.basename(canonicalEntry);
  const sourceSha256 = sha256File(canonicalEntry) ?? "";

  let staticCandidates: TestCaseInfo[] = [];
  try {
    const raw = fs.readFileSync(canonicalEntry, "utf8");
    staticCandidates = discoverTestsStaticDetailed(raw, canonicalEntry).tests;
  } catch {
    staticCandidates = [];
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
      timeouts: options.timeouts,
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
    sourceSha256,
  };
}

export function buildNativeTestPlan(
  discoveries: NativeDiscoveryResult[],
  selection: {
    workspaceRoot: string;
    names?: string[];
    excludeNames?: string[];
    filter?: string;
    mode?: ExecutionMode;
    maxPlanItems?: number;
  }
): NativeTestPlan {
  const maxItems = selection.maxPlanItems ?? 4096;
  const includeSet = selection.names && selection.names.length > 0 ? new Set(selection.names) : undefined;
  const excludeSet = new Set(selection.excludeNames ?? []);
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
    for (const entry of disc.tests) {
      const name = entry.identity.testName;
      if (includeSet && !includeSet.has(name)) continue;
      if (excludeSet.has(name)) continue;
      if (filterLower !== undefined && !name.toLowerCase().includes(filterLower)) continue;

      const key = nativeTestIdentityKey(entry.identity);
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
        });
      }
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
    timeouts?: NativeProtocolTimeouts;
    signal?: AbortSignal;
    onTestStart?: (item: NativeTestPlanItem) => void;
    onTestFinish?: (outcome: NativeTestOutcome) => void;
    onOutput?: (item: NativeTestPlanItem, stream: "stdout" | "stderr", text: string) => void;
  } = {},
  adapter: ProcessAdapter = defaultProcessAdapter,
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
): Promise<NativeTestSuiteResult> {
  const suiteStart = Date.now();
  let caps = options.capabilities;
  if (!caps) {
    const probe = await probeRuntime(options.runtime ?? {}, adapter, resolveExecutable);
    if (!probe.ok || !probe.capabilities) {
      const outcomes: NativeTestOutcome[] = plan.items.map((item) => ({
        identity: item.identity,
        status: "infrastructure-failure",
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
        abortedByCancellation: false,
        abortedByInfrastructure: true,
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

  for (let i = 0; i < plan.items.length; i++) {
    const item = plan.items[i];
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
    if (options.signal?.aborted || abortedByCancellation) {
      abortedByCancellation = true;
      const cancelledOutcome: NativeTestOutcome = {
        identity: item.identity,
        status: "cancelled",
        durationMs: 0,
        initDurationMs: 0,
        message: "Test execution cancelled before start.",
        source: { file: item.identity.canonicalFile },
        stdout: "",
        stderr: "",
        outputTruncated: false,
      };
      outcomes.push(cancelledOutcome);
      options.onTestFinish?.(cancelledOutcome);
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
        timeouts: options.timeouts,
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
        registrationIndex: raw.terminalResult.registrationIndex,
        stdout: raw.stdout,
        stderr: raw.stderr,
        outputTruncated: raw.outputTruncated,
      };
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

    outcomes.push(outcome);
    options.onTestFinish?.(outcome);
  }

  return {
    planId: plan.planId,
    workspaceRoot: plan.workspaceRoot,
    protocolVersion: NATIVE_TEST_PROTOCOL_VERSION,
    runtime: caps,
    outcomes,
    summary: summarizeNativeOutcomes(outcomes, Date.now() - suiteStart),
    abortedByCancellation,
    abortedByInfrastructure: false,
  };
}
