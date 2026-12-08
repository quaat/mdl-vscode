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
const DEBUG_TERMINATE_TIMEOUT_MS = 2_000;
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
}

export class MdlDebugClient {
  public readonly rootDir: string;
  private readonly config: RuntimeConfig;
  private readonly startTimeoutMs: number;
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
  private startPromise: Promise<DebugCapabilities> | undefined;
  private terminatePromise: Promise<void> | undefined;

  constructor(
    options: MdlDebugClientOptions,
    processAdapter: ProcessAdapter = defaultProcessAdapter
  ) {
    this.rootDir = options.rootDir;
    this.config = options.config ?? {};
    this.startTimeoutMs = options.startTimeoutMs ?? DEFAULT_DEBUG_START_TIMEOUT_MS;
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
        this.failAllPending(new MdlDebugError(err.code, err.message));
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
      this.failAllPending(new MdlDebugError("SPAWN_ERROR", err.message));
    });

    handle.onExit((code, signal) => {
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
      for (const listener of this.exitListeners) {
        listener({ code, signal });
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
      throw err;
    }
    const caps = (initResult.capabilities ?? {}) as DebugCapabilities;
    if (caps.debugSupported === false) {
      await this.forceKill();
      throw new MdlDebugError(
        "INCOMPATIBLE_RUNTIME",
        "Installed MDL-Racket runtime reports debugSupported: false"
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
    return raw.map((bp) => bp as DebugBreakpointInfo);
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
    return {
      frames: Array.isArray(res.frames) ? (res.frames as DebugStackFrameInfo[]) : [],
      totalFrames: typeof res.totalFrames === "number" ? res.totalFrames : 0,
    };
  }

  public async scopes(frameId: number): Promise<DebugScopeInfo[]> {
    const res = await this.sendRpc("scopes", { frameId });
    return Array.isArray(res.scopes) ? (res.scopes as DebugScopeInfo[]) : [];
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
    return {
      variables: Array.isArray(res.variables)
        ? (res.variables as DebugVariableInfo[])
        : [],
      totalVariables:
        typeof res.totalVariables === "number" ? res.totalVariables : 0,
    };
  }

  public async inputResponse(data: string, eof = false): Promise<void> {
    await this.sendRpc("inputResponse", { data, eof });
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
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      const off = this.onExit(done);
      handle.kill("SIGTERM");
      const timer = setTimeout(() => {
        if (!this.exited) {
          handle.kill("SIGKILL");
        }
        off();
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
    return this.sendRpcWithId(`dbg-${this.nextSeq++}`, op, params);
  }

  private sendRpcWithId(
    id: string,
    op: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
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
      this.emitEvent(msg as unknown as DebugProtocolEvent);
    }
  }

  private emitEvent(ev: DebugProtocolEvent): void {
    for (const listener of this.eventListeners) {
      listener(ev);
    }
  }

  private failAllPending(err: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      pending.reject(err);
    }
  }
}
