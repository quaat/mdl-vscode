import type { ListenerCapabilities } from "./protocol";

export interface RuntimeConfig {
  /** Path or command name for Racket executable (default: "racket"). User-scoped only. */
  racketPath?: string;
  /** Optional local mdl-racket checkout directory passed via `-S`. User-scoped only. */
  mdlRacketPath?: string;
  /** Optional extra environment variables (sanitized before spawn). */
  env?: Record<string, string>;
  /** Probe timeout in ms (default: 10_000). */
  probeTimeoutMs?: number;
}

export type RuntimeVmKind = "cs" | "bc" | "unknown";

export type ProbeErrorCode =
  | "RACKET_NOT_FOUND"
  | "INVALID_EXECUTABLE"
  | "MDL_PACKAGE_MISSING"
  | "PROBE_TIMEOUT"
  | "PROBE_CANCELLED"
  | "PROBE_FAILED";

export interface ResolvedMdlModules {
  langMain?: string;
  loader?: string;
  capabilities?: string;
  listener?: string;
  debugProtocol?: string;
  testProtocol?: string;
}

export interface RuntimeCapabilities {
  racketPath: string;
  racketVersion: string;
  vmKind: RuntimeVmKind;
  mdlRacketPath?: string;
  resolvedCollectionDir?: string;
  resolvedModules?: ResolvedMdlModules;
  packageVersion?: string;
  listenerProtocolVersions?: string[];
  debugProtocolVersions?: string[];
  testProtocolVersions?: string[];
  compatibilityStatus?: "verified" | "partial" | "unverified";
  warnings?: string[];
  langMdlSupported: boolean;
  loaderSupported: boolean;
  listenerSupported?: boolean;
  debugSupported?: boolean;
  testSupported?: boolean;
  listenerCapabilities?: ListenerCapabilities;
}

export interface ProbeResult {
  ok: boolean;
  capabilities?: RuntimeCapabilities;
  errorCode?: ProbeErrorCode;
  message: string;
  stderr?: string;
}

export type ExecutionMode = "lang-mdl" | "fload-loader";

const LANG_MDL_FIRST_LINE_RE = /^#lang\s+mdl(?:\s|$)/;

export function isLangMdlFirstLine(firstLine: string): boolean {
  return LANG_MDL_FIRST_LINE_RE.test(firstLine.trimStart());
}

export function detectExecutionModeFromFirstLine(firstLine: string): ExecutionMode {
  return isLangMdlFirstLine(firstLine) ? "lang-mdl" : "fload-loader";
}

export interface ExecutionRequest {
  entryFile: string;
  workingDirectory: string;
  mode: ExecutionMode;
  args?: string[];
  env?: Record<string, string>;
  runtime?: RuntimeConfig;
  /** Optional timeout in ms (omit for long-running / interactive programs). */
  timeoutMs?: number;
  /** Max retained stdout/stderr bytes in ExecutionOutcome (default: 1 MiB). */
  maxOutputBytes?: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export type ExecutionStatus =
  | "success"
  | "runtime-failure"
  | "cancelled"
  | "timeout"
  | "infrastructure-failure";

export interface RuntimeDiagnostic {
  filePath?: string;
  /** 1-based line number when known. */
  line?: number;
  /** 1-based column number when known. */
  column?: number;
  hasPosition: boolean;
  stage: "reader" | "compiler" | "loader" | "runtime" | "unknown";
  message: string;
  loadChain?: string[];
  raw: string;
}

export interface ExecutionOutcome {
  sessionId: string;
  status: ExecutionStatus;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  outputTruncated: boolean;
  diagnostics: RuntimeDiagnostic[];
  durationMs: number;
  errorMessage?: string;
}

export interface TestCaseInfo {
  id: string;
  name: string;
  kind: "deftest" | "define-test" | "test-register";
  /**
   * Static discovery classification:
   * - `"define-test"`: zero-argument `<DEFINE TEST-... () ...>` candidate
   * - `"test-register"`: `<TEST-REGISTER "name" ...>` static candidate
   * - `"static-candidate"`: `<DEFTEST "name" ...>` convention (not a native runtime primitive)
   */
  candidateKind?: "define-test" | "test-register" | "static-candidate";
  duplicate?: boolean;
  filePath: string;
  /** 1-based line number. */
  line: number;
  /** 1-based column number. */
  column: number;
}

export interface TestCaseResult {
  name: string;
  status: "passed" | "failed" | "skipped";
  message?: string;
}

export type TestSuiteStatus =
  | "passed"
  | "failed"
  | "no-tests"
  | "cancelled"
  | "timeout"
  | "infrastructure-failure";

export interface DisposeResult {
  disposedCount: number;
  remainingSessionIds: string[];
  terminationErrors: string[];
}

export interface TestMarkerParseResult {
  cases: TestCaseResult[];
  malformedLines: string[];
  duplicateNames: string[];
}

export interface TestSuiteResult {
  filePath: string;
  status: TestSuiteStatus;
  outcome: ExecutionOutcome;
  cases: TestCaseResult[];
  malformedLines: string[];
  duplicateNames: string[];
  missingTests: string[];
}

export interface SpawnedProcessHandle {
  readonly pid: number | undefined;
  onStdout(listener: (chunk: Buffer) => void): void;
  onStderr(listener: (chunk: Buffer) => void): void;
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  onError(listener: (err: Error) => void): void;
  writeStdin(data: string): void;
  endStdin(): void;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface SpawnOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  detached?: boolean;
}

export interface ProcessAdapter {
  spawn(command: string, args: string[], options: SpawnOptions): SpawnedProcessHandle;
  killProcessTree(pid: number, signal?: NodeJS.Signals): Promise<void>;
}
