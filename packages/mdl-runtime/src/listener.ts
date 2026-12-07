import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  buildSafeSpawnEnv,
  defaultProcessAdapter,
  resolveTrustedExecutable,
} from "./runner";
import {
  encodeFrame,
  FrameParser,
  LISTENER_PROTOCOL_VERSION,
  ListenerCapabilities,
  ListenerEvalResult,
  ListenerOutputEvent,
  ListenerState,
  MAX_REQUEST_BYTES,
} from "./protocol";
import { ProcessAdapter, RuntimeConfig, SpawnedProcessHandle } from "./types";

export const DEFAULT_MAX_OUTPUT_BYTES_PER_EVAL = 1024 * 1024; // 1 MiB
export const DEFAULT_MAX_QUEUE_DEPTH = 16;
export const DEFAULT_START_TIMEOUT_MS = 15_000;
const SHUTDOWN_TIMEOUT_MS = 2_000;
const MAX_STARTUP_STDERR_BYTES = 16 * 1024;

export class MdlListenerError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "MdlListenerError";
  }
}

export class MdlListenerCompatibilityError extends MdlListenerError {
  constructor(message: string) {
    super("INCOMPATIBLE_RUNTIME", message);
    this.name = "MdlListenerCompatibilityError";
  }
}

export interface MdlListenerSessionOptions {
  rootDir: string;
  config?: RuntimeConfig;
  maxOutputBytesPerEval?: number;
  maxQueueDepth?: number;
  startTimeoutMs?: number;
}

interface PendingRpc {
  id: string;
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
}

interface QueuedEvalTask {
  run: () => Promise<ListenerEvalResult>;
  resolve: (res: ListenerEvalResult) => void;
  reject: (err: Error) => void;
}

type StateListener = (state: ListenerState) => void;
type OutputListener = (event: ListenerOutputEvent) => void;
type ExitListener = (info: { code: number | null; signal: NodeJS.Signals | null }) => void;

export class MdlListenerSession {
  public readonly rootDir: string;
  private readonly config: RuntimeConfig;
  private readonly maxOutputBytesPerEval: number;
  private readonly maxQueueDepth: number;
  private readonly startTimeoutMs: number;

  private state: ListenerState = "starting";
  private capabilities: ListenerCapabilities | undefined;
  private handle: SpawnedProcessHandle | undefined;
  private parser: FrameParser | undefined;
  private nextRequestSeq = 1;
  private readonly pendingRpcs = new Map<string, PendingRpc>();
  private readonly evalQueue: QueuedEvalTask[] = [];
  private evalInFlight = false;
  private activeEvalOutputBytes = 0;
  private activeEvalOutputTruncated = false;
  private startupStderr = "";
  private startPromise: Promise<ListenerCapabilities> | undefined;
  private shutdownPromise: Promise<void> | undefined;
  private disposed = false;

  private readonly stateListeners = new Set<StateListener>();
  private readonly outputListeners = new Set<OutputListener>();
  private readonly exitListeners = new Set<ExitListener>();

  constructor(
    options: MdlListenerSessionOptions,
    private readonly adapter: ProcessAdapter = defaultProcessAdapter,
    private readonly resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
  ) {
    this.rootDir = path.resolve(options.rootDir);
    this.config = options.config ?? {};
    this.maxOutputBytesPerEval =
      options.maxOutputBytesPerEval ?? DEFAULT_MAX_OUTPUT_BYTES_PER_EVAL;
    this.maxQueueDepth = options.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH;
    this.startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  }

  getState(): ListenerState {
    return this.state;
  }

  getCapabilities(): ListenerCapabilities | undefined {
    return this.capabilities;
  }

  getQueueDepth(): number {
    return this.evalQueue.length + (this.evalInFlight ? 1 : 0);
  }

  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onOutput(listener: OutputListener): () => void {
    this.outputListeners.add(listener);
    return () => this.outputListeners.delete(listener);
  }

  onExit(listener: ExitListener): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  private setState(next: ListenerState): void {
    if (this.state === next) return;
    this.state = next;
    for (const listener of this.stateListeners) {
      listener(next);
    }
  }

  private emitOutput(event: ListenerOutputEvent): void {
    if (this.evalInFlight) {
      if (this.activeEvalOutputTruncated) return;
      const bytes = Buffer.byteLength(event.text, "utf8");
      if (this.activeEvalOutputBytes + bytes > this.maxOutputBytesPerEval) {
        this.activeEvalOutputTruncated = true;
        const notice: ListenerOutputEvent = {
          event: "output",
          stream: "stderr",
          text: `\n[listener output truncated at ${this.maxOutputBytesPerEval} bytes]\n`,
          requestId: event.requestId,
        };
        for (const listener of this.outputListeners) {
          listener(notice);
        }
        return;
      }
      this.activeEvalOutputBytes += bytes;
    }

    for (const listener of this.outputListeners) {
      listener(event);
    }
  }

  async start(): Promise<ListenerCapabilities> {
    if (this.capabilities && this.state !== "stopped" && this.state !== "failed") {
      return this.capabilities;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.doStart();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = undefined;
    }
  }

  private async doStart(): Promise<ListenerCapabilities> {
    if (this.disposed) {
      throw new MdlListenerError("SESSION_DISPOSED", "Listener session has been disposed.");
    }
    this.setState("starting");
    const racketPath = this.resolveExecutable(this.config.racketPath);
    const mdlRacketPath = this.config.mdlRacketPath?.trim() || undefined;
    if (mdlRacketPath && (mdlRacketPath.includes("\0") || !path.isAbsolute(mdlRacketPath))) {
      this.setState("failed");
      throw new MdlListenerError(
        "INVALID_EXECUTABLE",
        `Configured mdl.runtime.mdlRacketPath must be an absolute path: '${mdlRacketPath}'`
      );
    }

    const args: string[] = [];
    if (mdlRacketPath) {
      args.push("-S", mdlRacketPath);
    }
    args.push("-l", "mdl/listener-protocol", "--", this.rootDir);

    const env = buildSafeSpawnEnv(this.config.env);
    const handle = this.adapter.spawn(racketPath, args, {
      cwd: this.rootDir,
      env,
      detached: process.platform !== "win32",
    });
    this.handle = handle;

    this.parser = new FrameParser(
      (frame) => this.handleIncomingFrame(frame),
      (err) => {
        this.rejectAllPending(new MdlListenerError(err.code, err.message));
      }
    );

    const stderrDecoder = new StringDecoder("utf8");
    handle.onStdout((chunk) => {
      this.parser?.feed(chunk);
    });
    handle.onStderr((chunk) => {
      const text = stderrDecoder.write(chunk);
      if (this.startupStderr.length < MAX_STARTUP_STDERR_BYTES) {
        this.startupStderr += text.slice(0, MAX_STARTUP_STDERR_BYTES - this.startupStderr.length);
      }
      if (text.length > 0) {
        this.emitOutput({ event: "output", stream: "stderr", text });
      }
    });
    handle.onError((err) => {
      this.setState("failed");
      this.rejectAllPending(
        new MdlListenerError("SPAWN_ERROR", `Failed to spawn listener: ${err.message}`)
      );
    });
    handle.onExit((code, signal) => {
      const tail = stderrDecoder.end();
      if (tail.length > 0 && this.startupStderr.length < MAX_STARTUP_STDERR_BYTES) {
        this.startupStderr += tail.slice(0, MAX_STARTUP_STDERR_BYTES - this.startupStderr.length);
      }
      const wasStopping = this.state === "stopping" || this.disposed;
      if (!wasStopping && this.state !== "stopped") {
        this.setState("failed");
      } else {
        this.setState("stopped");
      }
      const exitErr = this.buildExitError(code, signal);
      this.rejectAllPending(exitErr);
      for (const listener of this.exitListeners) {
        listener({ code, signal });
      }
    });

    const initResult = await this.sendRpcWithTimeout(
      { op: "initialize", protocolVersion: LISTENER_PROTOCOL_VERSION },
      this.startTimeoutMs
    ).catch((err) => {
      if (!this.disposed) {
        this.setState("failed");
      }
      void this.killProcessTreeBestEffort();
      if (err instanceof MdlListenerCompatibilityError) {
        throw err;
      }
      if (this.looksLikeMissingListenerModule(this.startupStderr)) {
        throw new MdlListenerCompatibilityError(
          `Configured mdl-racket runtime does not provide 'mdl/listener-protocol'. Upgrade mdl-racket to a version supporting listener protocol v${LISTENER_PROTOCOL_VERSION}.`
        );
      }
      throw err;
    });

    const negotiatedVersion = initResult.protocolVersion;
    const rawCaps = initResult.capabilities as ListenerCapabilities | undefined;
    if (
      negotiatedVersion !== LISTENER_PROTOCOL_VERSION ||
      !rawCaps ||
      !Array.isArray(rawCaps.protocolVersions) ||
      !rawCaps.protocolVersions.includes(LISTENER_PROTOCOL_VERSION) ||
      rawCaps.persistentSession !== true
    ) {
      this.setState("failed");
      this.killProcessTreeBestEffort();
      throw new MdlListenerCompatibilityError(
        `Incompatible mdl-racket listener capabilities (protocolVersion=${String(negotiatedVersion)}). Expected v${LISTENER_PROTOCOL_VERSION} with persistentSession=true.`
      );
    }

    this.capabilities = rawCaps;
    if (this.state === "starting") {
      this.setState("ready");
    }
    return rawCaps;
  }

  private looksLikeMissingListenerModule(stderrText: string): boolean {
    return (
      stderrText.includes("collection not found") ||
      stderrText.includes("mdl/listener-protocol") ||
      stderrText.includes("cannot open module file")
    );
  }

  private buildExitError(code: number | null, signal: NodeJS.Signals | null): Error {
    if (this.looksLikeMissingListenerModule(this.startupStderr)) {
      return new MdlListenerCompatibilityError(
        `Configured mdl-racket runtime does not provide 'mdl/listener-protocol'. Upgrade mdl-racket to a version supporting listener protocol v${LISTENER_PROTOCOL_VERSION}.`
      );
    }
    return new MdlListenerError(
      "SESSION_EXITED",
      `Listener process exited (code=${String(code)}, signal=${String(signal)}).`
    );
  }

  private handleIncomingFrame(frame: Record<string, unknown>): void {
    const eventName = frame.event;
    if (eventName === "output") {
      const stream = frame.stream === "stderr" ? "stderr" : "stdout";
      const text = typeof frame.text === "string" ? frame.text : "";
      const requestId = typeof frame.requestId === "string" ? frame.requestId : undefined;
      this.emitOutput({ event: "output", stream, text, requestId });
      return;
    }

    if (eventName === "state") {
      const st = frame.state;
      if (typeof st === "string" && this.state !== "stopping" && !this.disposed) {
        this.setState(st as ListenerState);
      }
      return;
    }

    const id = typeof frame.id === "string" ? frame.id : "";
    if (!id) {
      const errObj = frame.error as { code?: string; message?: string } | undefined;
      if (frame.ok === false && errObj) {
        this.rejectAllPending(
          new MdlListenerError(
            errObj.code ?? "PROTOCOL_ERROR",
            errObj.message ?? "Listener protocol error"
          )
        );
      }
      return;
    }

    const pending = this.pendingRpcs.get(id);
    if (!pending) return;
    this.pendingRpcs.delete(id);

    if (frame.ok === true) {
      pending.resolve((frame.result as Record<string, unknown>) ?? {});
    } else {
      const errObj = (frame.error as { code?: string; message?: string } | undefined) ?? {};
      const code = errObj.code ?? "RPC_ERROR";
      const message = errObj.message ?? "Listener request failed";
      if (code === "UNSUPPORTED_PROTOCOL") {
        pending.reject(new MdlListenerCompatibilityError(message));
      } else {
        pending.reject(new MdlListenerError(code, message));
      }
    }
  }

  private sendRpc(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.handle) {
      return Promise.reject(
        new MdlListenerError("SESSION_NOT_STARTED", "Listener session is not running.")
      );
    }
    const id = String(this.nextRequestSeq++);
    const frameBuf = encodeFrame({ ...payload, id }, MAX_REQUEST_BYTES);
    return new Promise((resolve, reject) => {
      this.pendingRpcs.set(id, { id, resolve, reject });
      try {
        this.handle!.writeStdin(frameBuf.toString("utf8"));
      } catch (err) {
        this.pendingRpcs.delete(id);
        reject(
          new MdlListenerError(
            "WRITE_FAILED",
            `Failed to write listener frame: ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }
    });
  }

  private sendRpcWithTimeout(
    payload: Record<string, unknown>,
    timeoutMs: number
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new MdlListenerError(
            "START_TIMEOUT",
            `Listener initialization timed out after ${timeoutMs}ms.`
          )
        );
      }, timeoutMs);
      this.sendRpc(payload).then(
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

  private enqueueEval(run: () => Promise<ListenerEvalResult>): Promise<ListenerEvalResult> {
    if (this.disposed || this.state === "stopped" || this.state === "failed" || this.state === "stopping") {
      return Promise.reject(
        new MdlListenerError("SESSION_NOT_READY", `Listener session is in state '${this.state}'.`)
      );
    }
    if (this.evalQueue.length >= this.maxQueueDepth) {
      return Promise.reject(
        new MdlListenerError(
          "QUEUE_FULL",
          `Listener evaluation queue reached limit (${this.maxQueueDepth}).`
        )
      );
    }
    return new Promise<ListenerEvalResult>((resolve, reject) => {
      this.evalQueue.push({ run, resolve, reject });
      this.pumpQueue();
    });
  }

  private pumpQueue(): void {
    if (this.evalInFlight || this.evalQueue.length === 0) return;
    const task = this.evalQueue.shift()!;
    this.evalInFlight = true;
    this.activeEvalOutputBytes = 0;
    this.activeEvalOutputTruncated = false;

    task
      .run()
      .then(
        (res) => task.resolve(res),
        (err) => task.reject(err instanceof Error ? err : new Error(String(err)))
      )
      .finally(() => {
        this.evalInFlight = false;
        this.pumpQueue();
      });
  }

  async evaluate(source: string, sourceName: string = "<listener>"): Promise<ListenerEvalResult> {
    if (this.state === "starting" && !this.handle) {
      await this.start();
    }
    return this.enqueueEval(async () => {
      const res = await this.sendRpc({ op: "evaluate", source, sourceName });
      return res as unknown as ListenerEvalResult;
    });
  }

  async load(relPath: string): Promise<ListenerEvalResult> {
    if (this.state === "starting" && !this.handle) {
      await this.start();
    }
    return this.enqueueEval(async () => {
      const res = await this.sendRpc({ op: "load", path: relPath });
      return res as unknown as ListenerEvalResult;
    });
  }

  async interrupt(): Promise<{ interrupted: boolean }> {
    if (
      !this.handle ||
      (!this.evalInFlight &&
        this.state !== "evaluating" &&
        this.state !== "waiting-for-input")
    ) {
      return { interrupted: false };
    }
    this.setState("interrupting");
    const res = await this.sendRpc({ op: "interrupt" });
    return { interrupted: Boolean(res.interrupted) };
  }

  async sendInput(data: string, eof: boolean = false): Promise<{ accepted: boolean }> {
    if (!this.handle || this.state === "stopped" || this.state === "failed" || this.state === "stopping") {
      throw new MdlListenerError("SESSION_NOT_READY", "Listener session is not active.");
    }
    const res = await this.sendRpc({ op: "inputResponse", data, eof });
    return { accepted: Boolean(res.accepted) };
  }

  async shutdown(): Promise<void> {
    if (this.state === "stopped" || this.state === "failed") {
      return;
    }
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }
    this.shutdownPromise = this.doShutdown();
    return this.shutdownPromise;
  }

  private async doShutdown(): Promise<void> {
    this.setState("stopping");
    this.rejectQueuedTasks(new MdlListenerError("SESSION_STOPPING", "Listener session is stopping."));
    if (!this.handle) {
      this.setState("stopped");
      return;
    }

    const exitPromise = new Promise<void>((resolve) => {
      const off = this.onExit(() => {
        off();
        resolve();
      });
    });

    try {
      await Promise.race([
        this.sendRpc({ op: "shutdown" }),
        new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)),
      ]);
      await Promise.race([
        exitPromise,
        new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)),
      ]);
    } catch {
      // Fall through to process-tree kill
    }

    if (this.state !== "stopped" && this.state !== "failed") {
      await this.killProcessTreeBestEffort();
      this.setState("stopped");
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const disposeErr = new MdlListenerError("SESSION_DISPOSED", "Listener session disposed.");
    this.rejectQueuedTasks(disposeErr);
    this.rejectAllPending(disposeErr);
    void this.killProcessTreeBestEffort();
    if (this.state !== "failed") {
      this.setState("stopped");
    }
  }

  private async killProcessTreeBestEffort(): Promise<void> {
    const pid = this.handle?.pid;
    if (pid !== undefined) {
      await this.adapter.killProcessTree(pid, "SIGKILL").catch(() => undefined);
    } else {
      this.handle?.kill("SIGKILL");
    }
  }

  private rejectQueuedTasks(err: Error): void {
    while (this.evalQueue.length > 0) {
      const task = this.evalQueue.shift()!;
      task.reject(err);
    }
  }

  private rejectAllPending(err: Error): void {
    this.rejectQueuedTasks(err);
    for (const [id, pending] of this.pendingRpcs.entries()) {
      this.pendingRpcs.delete(id);
      pending.reject(err);
    }
  }
}
