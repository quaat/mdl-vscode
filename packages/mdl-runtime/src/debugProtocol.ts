import { StringDecoder } from "node:string_decoder";
import { encodeFrame, FrameParser, MAX_REQUEST_BYTES } from "./protocol";
import {
  buildSafeSpawnEnv,
  defaultProcessAdapter,
  resolveTrustedExecutable,
} from "./runner";
import { ProcessAdapter, RuntimeConfig, SpawnedProcessHandle } from "./types";

export const DEBUG_PROTOCOL_VERSION = "1.0";
export const DEFAULT_DEBUG_START_TIMEOUT_MS = 15_000;
export const DEFAULT_DEBUG_RPC_TIMEOUT_MS = 30_000;
const DEBUG_TERMINATE_TIMEOUT_MS = 4_000;
const DEBUG_NATURAL_EXIT_GRACE_MS = 500;
const DEBUG_KILL_TIMEOUT_MS = 3_000;
const MAX_DEBUG_STARTUP_STDERR_BYTES = 16 * 1024;

export type DebugLaunchMode = "lang-mdl" | "fload-loader";

export interface DebugCapabilities {
  packageVersion?: string;
  racketVersion?: string;
  racketVm?: string;
  debugSupported?: boolean;
  debugProtocolVersions?: string[];
  limits?: Record<string, number>;
}

export interface DebugLaunchParams {
  mode: DebugLaunchMode;
  rootDir: string;
  entryFile: string;
  stopOnEntry?: boolean;
}

export interface DebugBreakpointInfo {
  source: string;
  line: number;
  requestedLine: number;
  verified: boolean;
  status: "verified" | "relocated" | "pending" | "unverified";
  message?: string;
}

export interface DebugStackFrameInfo {
  id: number;
  name: string;
  kind: string;
  source?: string;
  line?: number;
  column?: number;
  attribution: string;
}

export interface DebugScopeInfo {
  name: string;
  variablesReference: number;
  expensive: boolean;
}

export interface DebugVariableInfo {
  name: string;
  value: string;
  type: string;
  variablesReference: number;
}

export type DebugProtocolEvent =
  | { event: "initialized" }
  | { event: "stopped"; reason: string; generation: number; message?: string }
  | { event: "continued" }
  | { event: "output"; stream: "stdout" | "stderr"; text: string }
  | { event: "breakpoint"; breakpoint: DebugBreakpointInfo }
  | { event: "exited"; exitCode: number }
  | { event: "terminated" };

export class MdlDebugError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "MdlDebugError";
  }
}

interface PendingDebugRpc {
  id: string;
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
}

export interface MdlDebugClientOptions {
  rootDir: string;
  config?: RuntimeConfig;
  startTimeoutMs?: number;
  rpcTimeoutMs?: number;
}

const VALID_BREAKPOINT_STATUSES = new Set([
  "verified",
  "relocated",
  "pending",
  "unverified",
]);

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);
}

export function validateDebugCapabilities(raw: unknown): DebugCapabilities | null {
  if (!isPlainObject(raw)) return null;
  if (raw.debugSupported !== undefined && typeof raw.debugSupported !== "boolean") {
    return null;
  }
  if (
    raw.debugProtocolVersions !== undefined &&
    (!Array.isArray(raw.debugProtocolVersions) ||
      !raw.debugProtocolVersions.every((v) => typeof v === "string"))
  ) {
    return null;
  }
  let limits: Record<string, number> | undefined;
  if (raw.limits !== undefined) {
    if (!isPlainObject(raw.limits)) return null;
    limits = {};
    for (const [k, v] of Object.entries(raw.limits)) {
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      limits[k] = v;
    }
  }
  return {
    packageVersion: typeof raw.packageVersion === "string" ? raw.packageVersion : undefined,
    racketVersion: typeof raw.racketVersion === "string" ? raw.racketVersion : undefined,
    racketVm: typeof raw.racketVm === "string" ? raw.racketVm : undefined,
    debugSupported: typeof raw.debugSupported === "boolean" ? raw.debugSupported : undefined,
    debugProtocolVersions: Array.isArray(raw.debugProtocolVersions)
      ? raw.debugProtocolVersions
      : undefined,
    limits,
  };
}

export function validateDebugBreakpoint(raw: unknown): DebugBreakpointInfo | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.source !== "string" ||
    typeof raw.line !== "number" ||
    !Number.isFinite(raw.line) ||
    typeof raw.verified !== "boolean" ||
    typeof raw.status !== "string" ||
    !VALID_BREAKPOINT_STATUSES.has(raw.status)
  ) {
    return null;
  }
  if (
    raw.requestedLine !== undefined &&
    (typeof raw.requestedLine !== "number" || !Number.isFinite(raw.requestedLine))
  ) {
    return null;
  }
  if (raw.message !== undefined && typeof raw.message !== "string") {
    return null;
  }
  return {
    source: raw.source,
    line: raw.line,
    requestedLine: typeof raw.requestedLine === "number" ? raw.requestedLine : raw.line,
    verified: raw.verified,
    status: raw.status as DebugBreakpointInfo["status"],
    ...(raw.message !== undefined ? { message: raw.message } : {}),
  };
}

export function validateDebugStackFrame(raw: unknown): DebugStackFrameInfo | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.id !== "number" ||
    !Number.isFinite(raw.id) ||
    typeof raw.name !== "string" ||
    typeof raw.kind !== "string" ||
    typeof raw.attribution !== "string"
  ) {
    return null;
  }
  if (raw.source !== undefined && raw.source !== null && typeof raw.source !== "string") {
    return null;
  }
  if (
    raw.line !== undefined &&
    raw.line !== null &&
    (typeof raw.line !== "number" || !Number.isFinite(raw.line))
  ) {
    return null;
  }
  if (
    raw.column !== undefined &&
    raw.column !== null &&
    (typeof raw.column !== "number" || !Number.isFinite(raw.column))
  ) {
    return null;
  }
  return {
    id: raw.id,
    name: raw.name,
    kind: raw.kind,
    ...(typeof raw.source === "string" ? { source: raw.source } : {}),
    ...(typeof raw.line === "number" ? { line: raw.line } : {}),
    ...(typeof raw.column === "number" ? { column: raw.column } : {}),
    attribution: raw.attribution,
  };
}

export function validateDebugScope(raw: unknown): DebugScopeInfo | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.name !== "string" ||
    typeof raw.variablesReference !== "number" ||
    !Number.isFinite(raw.variablesReference) ||
    typeof raw.expensive !== "boolean"
  ) {
    return null;
  }
  return {
    name: raw.name,
    variablesReference: raw.variablesReference,
    expensive: raw.expensive,
  };
}

export function validateDebugVariable(raw: unknown): DebugVariableInfo | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.name !== "string" ||
    typeof raw.value !== "string" ||
    typeof raw.type !== "string" ||
    typeof raw.variablesReference !== "number" ||
    !Number.isFinite(raw.variablesReference)
  ) {
    return null;
  }
  return {
    name: raw.name,
    value: raw.value,
    type: raw.type,
    variablesReference: raw.variablesReference,
  };
}

export function validateDebugEvent(raw: unknown): DebugProtocolEvent | null {
  if (!isPlainObject(raw) || typeof raw.event !== "string") return null;
  switch (raw.event) {
    case "initialized":
      return { event: "initialized" };
    case "continued":
      return { event: "continued" };
    case "terminated":
      return { event: "terminated" };
    case "stopped": {
      if (
        typeof raw.reason !== "string" ||
        typeof raw.generation !== "number" ||
        !Number.isFinite(raw.generation)
      ) {
        return null;
      }
      if (raw.message !== undefined && typeof raw.message !== "string") {
        return null;
      }
      return {
        event: "stopped",
        reason: raw.reason,
        generation: raw.generation,
        ...(raw.message !== undefined ? { message: raw.message } : {}),
      };
    }
    case "output": {
      if (
        (raw.stream !== "stdout" && raw.stream !== "stderr") ||
        typeof raw.text !== "string"
      ) {
        return null;
      }
      return { event: "output", stream: raw.stream, text: raw.text };
    }
    case "breakpoint": {
      const bp = validateDebugBreakpoint(raw.breakpoint);
      if (!bp) return null;
      return { event: "breakpoint", breakpoint: bp };
    }
    case "exited": {
      if (typeof raw.exitCode !== "number" || !Number.isFinite(raw.exitCode)) {
        return null;
      }
      return { event: "exited", exitCode: raw.exitCode };
    }
    default:
      return null;
  }
}

export class MdlDebugClient {
  public readonly rootDir: string;
  private readonly config: RuntimeConfig;
  private readonly startTimeoutMs: number;
  private readonly rpcTimeoutMs: number;
  private readonly processAdapter: ProcessAdapter;

  private handle: SpawnedProcessHandle | undefined;
  private parser: FrameParser | undefined;
  private nextSeq = 1;
  private readonly pending = new Map<string, PendingDebugRpc>();
  private readonly eventListeners = new Set<(ev: DebugProtocolEvent) => void>();
  private readonly exitListeners = new Set<
    (info: { code: number | null; signal: NodeJS.Signals | null }) => void
  >();
  private capabilities: DebugCapabilities | undefined;
  private startupStderr = "";
  private exited = false;
  private protocolFailed = false;
  private protocolFailureError: MdlDebugError | undefined;
  private terminatedEmitted = false;
  private startPromise: Promise<DebugCapabilities> | undefined;
  private terminatePromise: Promise<void> | undefined;

  constructor(
    options: MdlDebugClientOptions,
    processAdapter: ProcessAdapter = defaultProcessAdapter
  ) {
    this.rootDir = options.rootDir;
    this.config = options.config ?? {};
    this.startTimeoutMs = options.startTimeoutMs ?? DEFAULT_DEBUG_START_TIMEOUT_MS;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_DEBUG_RPC_TIMEOUT_MS;
    this.processAdapter = processAdapter;
  }

  public onEvent(listener: (ev: DebugProtocolEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  public onExit(
    listener: (info: { code: number | null; signal: NodeJS.Signals | null }) => void
  ): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  public getCapabilities(): DebugCapabilities | undefined {
    return this.capabilities;
  }

  public async start(): Promise<DebugCapabilities> {
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.doStart();
    return this.startPromise;
  }

  private async doStart(): Promise<DebugCapabilities> {
    const env = buildSafeSpawnEnv(this.config.env);
    const racketExe = resolveTrustedExecutable(
      this.config.racketPath ?? "racket",
      env
    );
    const args: string[] = [];
    if (this.config.mdlRacketPath) {
      args.push("-S", this.config.mdlRacketPath);
    }
    args.push("-l", "mdl/debug-protocol");

    const handle = this.processAdapter.spawn(racketExe, args, {
      cwd: this.rootDir,
      env,
      detached: process.platform !== "win32",
    });
    this.handle = handle;

    const parser = new FrameParser(
      (msg) => this.handleIncomingFrame(msg),
      (err) => {
        this.handleProtocolFailure(new MdlDebugError(err.code, err.message));
      }
    );
    this.parser = parser;

    handle.onStdout((chunk) => {
      parser.feed(chunk);
    });

    const stderrDecoder = new StringDecoder("utf8");
    handle.onStderr((chunk) => {
      const text = stderrDecoder.write(chunk);
      if (this.startupStderr.length < MAX_DEBUG_STARTUP_STDERR_BYTES) {
        this.startupStderr += text.slice(
          0,
          MAX_DEBUG_STARTUP_STDERR_BYTES - this.startupStderr.length
        );
      }
      if (text.length > 0) {
        this.emitEvent({ event: "output", stream: "stderr", text });
      }
    });

    handle.onError((err) => {
      const firstExit = !this.exited;
      this.exited = true;
      this.failAllPending(new MdlDebugError("SPAWN_ERROR", err.message));
      if (firstExit) {
        this.notifyExitListeners({ code: null, signal: null });
      }
    });

    handle.onExit((code, signal) => {
      const firstExit = !this.exited;
      this.exited = true;
      const tail = stderrDecoder.end();
      if (tail.length > 0) {
        this.emitEvent({ event: "output", stream: "stderr", text: tail });
      }
      const detail = this.startupStderr.trim();
      const suffix = detail ? `: ${detail}` : "";
      this.failAllPending(
        new MdlDebugError(
          "PROCESS_EXITED",
          `Debug runtime exited (code=${String(code)}, signal=${String(signal)})${suffix}`
        )
      );
      if (firstExit) {
        this.notifyExitListeners({ code, signal });
      }
    });

    let initResult: Record<string, unknown>;
    try {
      initResult = await this.sendRpcWithTimeout(
        "initialize",
        { protocolVersion: DEBUG_PROTOCOL_VERSION },
        this.startTimeoutMs
      );
    } catch (err) {
      await this.forceKill();
      this.startPromise = undefined;
      if (
        err instanceof MdlDebugError &&
        err.code === "PROCESS_EXITED" &&
        /collection not found|mdl\/debug-protocol/i.test(this.startupStderr)
      ) {
        throw new MdlDebugError(
          "INCOMPATIBLE_RUNTIME",
          "Installed MDL-Racket runtime does not provide mdl/debug-protocol. Install an MDL-Racket build with native debugger support or configure mdl.runtime.mdlRacketPath."
        );
      }
      throw err;
    }
    const replyVersion = initResult.protocolVersion;
    const caps = validateDebugCapabilities(initResult.capabilities);
    if (
      replyVersion !== DEBUG_PROTOCOL_VERSION ||
      !caps ||
      caps.debugSupported !== true ||
      !caps.debugProtocolVersions?.includes(DEBUG_PROTOCOL_VERSION)
    ) {
      await this.forceKill();
      this.startPromise = undefined;
      throw new MdlDebugError(
        "INCOMPATIBLE_RUNTIME",
        `Installed MDL-Racket runtime is incompatible with debug protocol v${DEBUG_PROTOCOL_VERSION} (replyVersion=${String(replyVersion)}, debugSupported=${String(caps?.debugSupported)}, supportedVersions=${JSON.stringify(caps?.debugProtocolVersions ?? [])}).`
      );
    }
    this.capabilities = caps;
    return caps;
  }

  public async launch(params: DebugLaunchParams): Promise<void> {
    await this.sendRpc("launch", {
      mode: params.mode,
      rootDir: params.rootDir,
      entryFile: params.entryFile,
      stopOnEntry: Boolean(params.stopOnEntry),
    });
  }

  public async setBreakpoints(
    source: string,
    lines: number[]
  ): Promise<DebugBreakpointInfo[]> {
    const res = await this.sendRpc("setBreakpoints", { source, lines });
    const raw = Array.isArray(res.breakpoints) ? res.breakpoints : [];
    const valid: DebugBreakpointInfo[] = [];
    for (const item of raw) {
      const bp = validateDebugBreakpoint(item);
      if (bp) {
        valid.push(bp);
      } else {
        this.emitEvent({
          event: "output",
          stream: "stderr",
          text: "[debug-protocol] Dropped malformed breakpoint entry from runtime response.\n",
        });
      }
    }
    return valid;
  }

  public async configurationDone(): Promise<void> {
    await this.sendRpc("configurationDone", {});
  }

  public async continueExecution(): Promise<boolean> {
    const res = await this.sendRpc("continue", {});
    return Boolean(res.resumed);
  }

  public async stepIn(): Promise<boolean> {
    const res = await this.sendRpc("stepIn", {});
    return Boolean(res.resumed);
  }

  public async stepOver(): Promise<boolean> {
    const res = await this.sendRpc("stepOver", {});
    return Boolean(res.resumed);
  }

  public async stepOut(): Promise<boolean> {
    const res = await this.sendRpc("stepOut", {});
    return Boolean(res.resumed);
  }

  public async pause(): Promise<void> {
    await this.sendRpc("pause", {});
  }

  public async stackTrace(
    startFrame = 0,
    levels = 50
  ): Promise<{ frames: DebugStackFrameInfo[]; totalFrames: number }> {
    const res = await this.sendRpc("stackTrace", { startFrame, levels });
    const raw = Array.isArray(res.frames) ? res.frames : [];
    const frames: DebugStackFrameInfo[] = [];
    for (const item of raw) {
      const frame = validateDebugStackFrame(item);
      if (frame) {
        frames.push(frame);
      } else {
        this.emitEvent({
          event: "output",
          stream: "stderr",
          text: "[debug-protocol] Dropped malformed stack frame from runtime response.\n",
        });
      }
    }
    return {
      frames,
      totalFrames: typeof res.totalFrames === "number" ? res.totalFrames : frames.length,
    };
  }

  public async scopes(frameId: number): Promise<DebugScopeInfo[]> {
    const res = await this.sendRpc("scopes", { frameId });
    const raw = Array.isArray(res.scopes) ? res.scopes : [];
    const scopes: DebugScopeInfo[] = [];
    for (const item of raw) {
      const scope = validateDebugScope(item);
      if (scope) {
        scopes.push(scope);
      } else {
        this.emitEvent({
          event: "output",
          stream: "stderr",
          text: "[debug-protocol] Dropped malformed scope entry from runtime response.\n",
        });
      }
    }
    return scopes;
  }

  public async variables(
    variablesReference: number,
    start = 0,
    count = 100
  ): Promise<{ variables: DebugVariableInfo[]; totalVariables: number }> {
    const res = await this.sendRpc("variables", {
      variablesReference,
      start,
      count,
    });
    const raw = Array.isArray(res.variables) ? res.variables : [];
    const variables: DebugVariableInfo[] = [];
    for (const item of raw) {
      const v = validateDebugVariable(item);
      if (v) {
        variables.push(v);
      } else {
        this.emitEvent({
          event: "output",
          stream: "stderr",
          text: "[debug-protocol] Dropped malformed variable entry from runtime response.\n",
        });
      }
    }
    return {
      variables,
      totalVariables:
        typeof res.totalVariables === "number" ? res.totalVariables : variables.length,
    };
  }

  public async terminate(): Promise<void> {
    if (this.terminatePromise) {
      return this.terminatePromise;
    }
    this.terminatePromise = this.doTerminate();
    return this.terminatePromise;
  }

  private async doTerminate(): Promise<void> {
    if (!this.handle || this.exited) {
      return;
    }
    try {
      await this.sendRpcWithTimeout("terminate", {}, DEBUG_TERMINATE_TIMEOUT_MS);
    } catch {
      // Fall through to process termination
    }
    if (!this.exited) {
      await new Promise<void>((resolve) => {
        if (this.exited) {
          resolve();
          return;
        }
        let off: (() => void) | undefined;
        const timer = setTimeout(() => {
          off?.();
          resolve();
        }, DEBUG_NATURAL_EXIT_GRACE_MS);
        if (typeof timer.unref === "function") {
          timer.unref();
        }
        off = this.onExit(() => {
          clearTimeout(timer);
          off?.();
          resolve();
        });
      });
    }
    if (!this.exited) {
      await this.forceKill();
    }
  }

  private async forceKill(): Promise<void> {
    const handle = this.handle;
    if (!handle || this.exited) {
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let off: (() => void) | undefined;
      const done = () => {
        if (!settled) {
          settled = true;
          if (timer) {
            clearTimeout(timer);
          }
          off?.();
          resolve();
        }
      };
      off = this.onExit(done);
      if (handle.pid !== undefined) {
        void this.processAdapter.killProcessTree(handle.pid, "SIGTERM");
      } else {
        handle.kill("SIGTERM");
      }
      timer = setTimeout(() => {
        if (!this.exited) {
          if (handle.pid !== undefined) {
            void this.processAdapter.killProcessTree(handle.pid, "SIGKILL");
          } else {
            handle.kill("SIGKILL");
          }
        }
        done();
      }, DEBUG_KILL_TIMEOUT_MS);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
    });
  }

  private sendRpcWithTimeout(
    op: string,
    params: Record<string, unknown>,
    timeoutMs: number
  ): Promise<Record<string, unknown>> {
    const id = `dbg-${this.nextSeq++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new MdlDebugError(
            "TIMEOUT",
            `Debug operation '${op}' timed out after ${timeoutMs}ms`
          )
        );
      }, timeoutMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
      this.sendRpcWithId(id, op, params).then(
        (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  private sendRpc(
    op: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    return this.sendRpcWithTimeout(op, params, this.rpcTimeoutMs);
  }

  private sendRpcWithId(
    id: string,
    op: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    if (this.protocolFailed) {
      return Promise.reject(
        this.protocolFailureError ??
          new MdlDebugError("PROTOCOL_FAILED", "Debug session invalidated by protocol framing error")
      );
    }
    const handle = this.handle;
    if (!handle || this.exited) {
      return Promise.reject(
        new MdlDebugError("NOT_RUNNING", "MDL debug process is not running")
      );
    }
    const payload: Record<string, unknown> = { id, op, ...params };
    const frame = encodeFrame(payload);
    if (frame.byteLength > MAX_REQUEST_BYTES) {
      return Promise.reject(
        new MdlDebugError(
          "REQUEST_TOO_LARGE",
          `Debug request '${op}' exceeds ${MAX_REQUEST_BYTES} bytes`
        )
      );
    }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { id, resolve, reject });
      handle.writeStdin(frame.toString("utf8"));
    });
  }

  private handleIncomingFrame(msg: Record<string, unknown>): void {
    if (typeof msg.id === "string") {
      const pending = this.pending.get(msg.id);
      if (!pending) {
        return;
      }
      this.pending.delete(msg.id);
      if (msg.ok === true) {
        pending.resolve((msg.result ?? {}) as Record<string, unknown>);
      } else {
        const errObj = (msg.error ?? {}) as Record<string, unknown>;
        const code = typeof errObj.code === "string" ? errObj.code : "PROTOCOL_ERROR";
        const message =
          typeof errObj.message === "string"
            ? errObj.message
            : "Unknown debug protocol error";
        pending.reject(new MdlDebugError(code, message));
      }
      return;
    }

    if (typeof msg.event === "string") {
      const ev = validateDebugEvent(msg);
      if (ev) {
        this.emitEvent(ev);
      } else {
        this.emitEvent({
          event: "output",
          stream: "stderr",
          text: `[debug-protocol] Dropped malformed '${msg.event}' event from runtime.\n`,
        });
      }
    }
  }

  private handleProtocolFailure(err: MdlDebugError): void {
    if (this.protocolFailed) {
      return;
    }
    this.protocolFailed = true;
    this.protocolFailureError = err;
    this.emitEvent({
      event: "output",
      stream: "stderr",
      text: `[debug-protocol] Fatal framing error (${err.code}): ${err.message}\n`,
    });
    this.failAllPending(err);
    this.emitEvent({ event: "terminated" });
    void this.forceKill();
  }

  private emitEvent(ev: DebugProtocolEvent): void {
    if (ev.event === "terminated") {
      if (this.terminatedEmitted) {
        return;
      }
      this.terminatedEmitted = true;
    }
    for (const listener of this.eventListeners) {
      try {
        listener(ev);
      } catch {
        // Isolate listener failures from the protocol stream handler
      }
    }
  }

  private notifyExitListeners(info: {
    code: number | null;
    signal: NodeJS.Signals | null;
  }): void {
    for (const listener of this.exitListeners) {
      try {
        listener(info);
      } catch {
        // Isolate exit listener failures
      }
    }
  }

  private failAllPending(err: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      pending.reject(err);
    }
  }
}
