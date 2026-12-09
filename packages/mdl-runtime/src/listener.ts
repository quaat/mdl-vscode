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
  isValidListenerState,
  LISTENER_PROTOCOL_VERSION,
  ListenerCapabilities,
  ListenerEvalResult,
  ListenerOutputEvent,
  ListenerState,
  ListenerWaitingForInputEvent,
  MAX_PENDING_CONTROL_REQUESTS,
  MAX_PENDING_INPUT_BYTES,
  MAX_REQUEST_BYTES,
  SourceDescriptor,
  validateCapabilities,
  validateEvalResult,
} from "./protocol";
import { ProcessAdapter, RuntimeConfig, SpawnedProcessHandle } from "./types";

export const DEFAULT_MAX_OUTPUT_BYTES_PER_EVAL = 1024 * 1024; // 1 MiB
export const DEFAULT_MAX_QUEUE_DEPTH = 16;
export const DEFAULT_START_TIMEOUT_MS = 15_000;
export const DEFAULT_CONTROL_TIMEOUT_MS = 10_000;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 2_000;
const EXIT_AFTER_KILL_TIMEOUT_MS = 3_000;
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

export interface ListenerDiagnosticEntry {
  elapsedMs: number;
  pid: number | undefined;
  requestId?: string;
  op?: string;
  state: ListenerState;
  pendingCount: number;
  message: string;
}

export interface MdlListenerSessionOptions {
  rootDir: string;
  config?: RuntimeConfig;
  maxOutputBytesPerEval?: number;
  maxQueueDepth?: number;
  startTimeoutMs?: number;
  controlTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  onDiagnostic?: (entry: ListenerDiagnosticEntry) => void;
}

interface PendingRpc {
  id: string;
  kind: "eval" | "control";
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
type WaitingListener = (event: ListenerWaitingForInputEvent) => void;
type ExitListener = (info: { code: number | null; signal: NodeJS.Signals | null }) => void;

export class MdlListenerSession {
  public readonly rootDir: string;
  private readonly config: RuntimeConfig;
  private readonly maxOutputBytesPerEval: number;
  private readonly maxQueueDepth: number;
  private readonly startTimeoutMs: number;
  private readonly controlTimeoutMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly onDiagnostic?: (entry: ListenerDiagnosticEntry) => void;
  private readonly createdAtMs = Date.now();

  private state: ListenerState = "starting";
  private capabilities: ListenerCapabilities | undefined;
  private handle: SpawnedProcessHandle | undefined;
  private parser: FrameParser | undefined;
  private nextRequestSeq = 1;
  private readonly pendingRpcs = new Map<string, PendingRpc>();
  private pendingControlCount = 0;
  private readonly evalQueue: QueuedEvalTask[] = [];
  private evalInFlight = false;
  private activeEvalRequestId: string | undefined;
  private activeEvalOutputBytes = 0;
  private activeEvalOutputTruncated = false;
  private startupStderr = "";
  private startPromise: Promise<ListenerCapabilities> | undefined;
  private shutdownPromise: Promise<void> | undefined;
  private exited = false;
  private exitPromise: Promise<void> | undefined;
  private resolveExit: (() => void) | undefined;
  private terminalFailureError: Error | undefined;
  private disposed = false;

  private readonly stateListeners = new Set<StateListener>();
  private readonly outputListeners = new Set<OutputListener>();
  private readonly waitingListeners = new Set<WaitingListener>();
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
    this.controlTimeoutMs = options.controlTimeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
    this.onDiagnostic = options.onDiagnostic;
  }

  getPid(): number | undefined {
    return this.handle?.pid;
  }

  private emitDiagnostic(
    message: string,
    opts?: { requestId?: string; op?: string }
  ): void {
    if (!this.onDiagnostic) return;
    try {
      this.onDiagnostic({
        elapsedMs: Date.now() - this.createdAtMs,
        pid: this.handle?.pid,
        requestId: opts?.requestId,
        op: opts?.op,
        state: this.state,
        pendingCount: this.pendingRpcs.size,
        message,
      });
    } catch {
      // Never let diagnostic hooks disrupt protocol handling
    }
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

  getActiveEvalRequestId(): string | undefined {
    return this.activeEvalRequestId;
  }

  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onOutput(listener: OutputListener): () => void {
    this.outputListeners.add(listener);
    return () => this.outputListeners.delete(listener);
  }

  onWaitingForInput(listener: WaitingListener): () => void {
    this.waitingListeners.add(listener);
    return () => this.waitingListeners.delete(listener);
  }

  onExit(listener: ExitListener): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  private setState(next: ListenerState): void {
    if (this.state === next) return;
    this.state = next;
    this.emitDiagnostic(`state -> ${next}`);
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
    if (this.terminalFailureError || this.state === "failed" || this.state === "stopped") {
      throw (
        this.terminalFailureError ??
        new MdlListenerError(
          "SESSION_NOT_READY",
          `Listener session is in terminal state '${this.state}'; explicit restart is required.`
        )
      );
    }
    if (this.capabilities) {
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
    this.exited = false;
    this.exitPromise = new Promise<void>((resolve) => {
      this.resolveExit = resolve;
    });

    const handle = this.adapter.spawn(racketPath, args, {
      cwd: this.rootDir,
      env,
      detached: process.platform !== "win32",
    });
    this.handle = handle;

    this.parser = new FrameParser(
      (frame) => this.handleIncomingFrame(frame),
      (err) => {
        this.failSessionTerminal(new MdlListenerError(err.code, err.message));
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
      this.failSessionTerminal(
        new MdlListenerError("SPAWN_ERROR", `Failed to spawn listener: ${err.message}`)
      );
    });
    handle.onExit((code, signal) => {
      this.exited = true;
      this.emitDiagnostic(`exit code=${String(code)} signal=${String(signal)}`);
      this.resolveExit?.();
      const tail = stderrDecoder.end();
      if (tail.length > 0 && this.startupStderr.length < MAX_STARTUP_STDERR_BYTES) {
        this.startupStderr += tail.slice(0, MAX_STARTUP_STDERR_BYTES - this.startupStderr.length);
      }
      const wasStopping = this.state === "stopping" || this.disposed;
      const exitErr = this.buildExitError(code, signal);
      if (!wasStopping && this.state !== "stopped") {
        if (!this.terminalFailureError) {
          this.terminalFailureError = exitErr;
        }
        this.setState("failed");
      } else {
        this.setState("stopped");
      }
      this.rejectAllPending(this.terminalFailureError ?? exitErr);
      for (const listener of this.exitListeners) {
        listener({ code, signal });
      }
    });

    const initResult = await this.sendRpcWithTimeout(
      { op: "initialize", protocolVersion: LISTENER_PROTOCOL_VERSION },
      "control",
      this.startTimeoutMs
    ).catch((err) => {
      const finalErr =
        err instanceof MdlListenerCompatibilityError
          ? err
          : this.looksLikeMissingListenerModule(this.startupStderr)
            ? new MdlListenerCompatibilityError(
                `Configured mdl-racket runtime does not provide 'mdl/listener-protocol'. Upgrade mdl-racket to a version supporting listener protocol v${LISTENER_PROTOCOL_VERSION}.`
              )
            : err instanceof Error
              ? err
              : new Error(String(err));
      if (!this.disposed) {
        this.failSessionTerminal(finalErr);
      } else {
        void this.killProcessTreeBestEffort();
      }
      throw finalErr;
    });

    const negotiatedVersion = initResult.protocolVersion;
    const validatedCaps = validateCapabilities(initResult.capabilities);
    if (
      negotiatedVersion !== LISTENER_PROTOCOL_VERSION ||
      !validatedCaps ||
      !validatedCaps.protocolVersions.includes(LISTENER_PROTOCOL_VERSION) ||
      validatedCaps.persistentSession !== true
    ) {
      const compatErr = new MdlListenerCompatibilityError(
        `Incompatible mdl-racket listener capabilities (protocolVersion=${String(negotiatedVersion)}). Expected v${LISTENER_PROTOCOL_VERSION} with persistentSession=true.`
      );
      this.failSessionTerminal(compatErr);
      throw compatErr;
    }

    this.capabilities = validatedCaps;
    if (this.state === "starting") {
      this.setState("ready");
    }
    return validatedCaps;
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

  private failSessionTerminal(err: Error): void {
    if (!this.terminalFailureError) {
      this.terminalFailureError = err;
    }
    if (this.state !== "stopped" && this.state !== "failed") {
      this.setState("failed");
    }
    this.rejectAllPending(this.terminalFailureError);
    void this.killProcessTreeBestEffort();
  }

  private handleIncomingFrame(frame: Record<string, unknown>): void {
    const eventName = frame.event;
    if (eventName === "output") {
      const stream = frame.stream === "stderr" ? "stderr" : frame.stream === "stdout" ? "stdout" : null;
      if (!stream || typeof frame.text !== "string") {
        this.failSessionTerminal(
          new MdlListenerError("INVALID_PROTOCOL_PAYLOAD", "Malformed listener output event.")
        );
        return;
      }
      const requestId = typeof frame.requestId === "string" ? frame.requestId : undefined;
      this.emitOutput({ event: "output", stream, text: frame.text, requestId });
      return;
    }

    if (eventName === "waitingForInput") {
      const requestId = typeof frame.requestId === "string" ? frame.requestId : undefined;
      this.emitDiagnostic("event waitingForInput", { requestId });
      const ev: ListenerWaitingForInputEvent = { event: "waitingForInput", requestId };
      for (const listener of this.waitingListeners) {
        listener(ev);
      }
      return;
    }

    if (eventName === "state") {
      if (!isValidListenerState(frame.state)) {
        this.failSessionTerminal(
          new MdlListenerError(
            "INVALID_PROTOCOL_PAYLOAD",
            `Invalid listener state event: '${String(frame.state)}'`
          )
        );
        return;
      }
      if (this.state !== "stopping" && this.state !== "failed" && !this.disposed) {
        this.setState(frame.state);
      }
      return;
    }

    const id = typeof frame.id === "string" ? frame.id : "";
    if (!id) {
      const errObj = frame.error as { code?: unknown; message?: unknown } | undefined;
      if (frame.ok === false && errObj && typeof errObj === "object") {
        const code = typeof errObj.code === "string" ? errObj.code : "PROTOCOL_ERROR";
        const message =
          typeof errObj.message === "string" ? errObj.message : "Listener protocol error";
        this.failSessionTerminal(new MdlListenerError(code, message));
      } else {
        this.failSessionTerminal(
          new MdlListenerError("INVALID_PROTOCOL_PAYLOAD", "Listener frame missing id/event.")
        );
      }
      return;
    }

    const pending = this.pendingRpcs.get(id);
    if (!pending) return;
    this.pendingRpcs.delete(id);
    if (pending.kind === "control" && this.pendingControlCount > 0) {
      this.pendingControlCount--;
    }
    this.emitDiagnostic(`recv response ok=${String(frame.ok)}`, { requestId: id });

    if (frame.ok === true) {
      if (!frame.result || typeof frame.result !== "object" || Array.isArray(frame.result)) {
        const err = new MdlListenerError(
          "INVALID_PROTOCOL_PAYLOAD",
          "Listener response 'result' must be an object."
        );
        pending.reject(err);
        this.failSessionTerminal(err);
        return;
      }
      pending.resolve(frame.result as Record<string, unknown>);
    } else if (frame.ok === false) {
      const errObj = frame.error;
      if (!errObj || typeof errObj !== "object" || Array.isArray(errObj)) {
        const err = new MdlListenerError(
          "INVALID_PROTOCOL_PAYLOAD",
          "Listener error response missing 'error' object."
        );
        pending.reject(err);
        this.failSessionTerminal(err);
        return;
      }
      const typedErr = errObj as Record<string, unknown>;
      const code = typeof typedErr.code === "string" ? typedErr.code : "RPC_ERROR";
      const message =
        typeof typedErr.message === "string" ? typedErr.message : "Listener request failed";
      if (code === "UNSUPPORTED_PROTOCOL") {
        pending.reject(new MdlListenerCompatibilityError(message));
      } else {
        pending.reject(new MdlListenerError(code, message));
      }
    } else {
      const err = new MdlListenerError(
        "INVALID_PROTOCOL_PAYLOAD",
        "Listener response missing boolean 'ok' field."
      );
      pending.reject(err);
      this.failSessionTerminal(err);
    }
  }

  private sendRpc(
    payload: Record<string, unknown>,
    kind: "eval" | "control",
    explicitId?: string
  ): Promise<Record<string, unknown>> {
    if (!this.handle) {
      return Promise.reject(
        new MdlListenerError("SESSION_NOT_STARTED", "Listener session is not running.")
      );
    }
    if (this.terminalFailureError) {
      return Promise.reject(this.terminalFailureError);
    }
    if (kind === "control" && this.pendingControlCount >= MAX_PENDING_CONTROL_REQUESTS) {
      return Promise.reject(
        new MdlListenerError(
          "CONTROL_QUEUE_FULL",
          `Pending control requests reached limit (${MAX_PENDING_CONTROL_REQUESTS}).`
        )
      );
    }

    const id = explicitId ?? String(this.nextRequestSeq++);
    const op = typeof payload.op === "string" ? payload.op : undefined;
    if (kind === "eval") {
      this.activeEvalRequestId = id;
    } else {
      this.pendingControlCount++;
    }

    let frameBuf: Buffer;
    try {
      frameBuf = encodeFrame({ ...payload, id }, MAX_REQUEST_BYTES);
    } catch (err) {
      if (kind === "eval" && this.activeEvalRequestId === id) {
        this.activeEvalRequestId = undefined;
      } else if (kind === "control" && this.pendingControlCount > 0) {
        this.pendingControlCount--;
      }
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }

    this.emitDiagnostic(`send ${op ?? "rpc"}`, { requestId: id, op });
    return new Promise((resolve, reject) => {
      this.pendingRpcs.set(id, { id, kind, resolve, reject });
      try {
        this.handle!.writeStdin(frameBuf.toString("utf8"));
      } catch (err) {
        this.pendingRpcs.delete(id);
        if (kind === "eval" && this.activeEvalRequestId === id) {
          this.activeEvalRequestId = undefined;
        } else if (kind === "control" && this.pendingControlCount > 0) {
          this.pendingControlCount--;
        }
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
    kind: "eval" | "control",
    timeoutMs: number,
    timeoutCode: "START_TIMEOUT" | "CONTROL_TIMEOUT" | "SHUTDOWN_TIMEOUT" = "START_TIMEOUT"
  ): Promise<Record<string, unknown>> {
    const id = String(this.nextRequestSeq++);
    const op = typeof payload.op === "string" ? payload.op : "rpc";
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const pending = this.pendingRpcs.get(id);
        if (pending) {
          this.pendingRpcs.delete(id);
          if (pending.kind === "control" && this.pendingControlCount > 0) {
            this.pendingControlCount--;
          }
        }
        const err = new MdlListenerError(
          timeoutCode,
          timeoutCode === "START_TIMEOUT"
            ? `Listener initialization timed out after ${timeoutMs}ms.`
            : `Listener control request '${op}' timed out after ${timeoutMs}ms.`
        );
        this.emitDiagnostic(`timeout ${op} (${timeoutCode})`, { requestId: id, op });
        if (timeoutCode === "CONTROL_TIMEOUT") {
          this.failSessionTerminal(err);
        }
        reject(err);
      }, timeoutMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
      this.sendRpc(payload, kind, id).then(
        (res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(res);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  private enqueueEval(run: () => Promise<ListenerEvalResult>): Promise<ListenerEvalResult> {
    if (
      this.disposed ||
      this.terminalFailureError ||
      this.state === "stopped" ||
      this.state === "failed" ||
      this.state === "stopping"
    ) {
      return Promise.reject(
        this.terminalFailureError ??
          new MdlListenerError(
            "SESSION_NOT_READY",
            `Listener session is in state '${this.state}'.`
          )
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
    if (this.terminalFailureError || this.state === "failed" || this.state === "stopped" || this.disposed) {
      this.rejectQueuedTasks(
        this.terminalFailureError ??
          new MdlListenerError("SESSION_NOT_READY", `Listener session is '${this.state}'.`)
      );
      return;
    }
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
        this.activeEvalRequestId = undefined;
        this.pumpQueue();
      });
  }

  async evaluate(
    source: string,
    sourceOrDescriptor: string | SourceDescriptor = "<listener>"
  ): Promise<ListenerEvalResult> {
    if (this.state === "starting" && !this.handle) {
      await this.start();
    }
    const descriptor: SourceDescriptor | undefined =
      typeof sourceOrDescriptor === "string" ? undefined : sourceOrDescriptor;
    const sourceName =
      typeof sourceOrDescriptor === "string" ? sourceOrDescriptor : sourceOrDescriptor.sourceName;

    return this.enqueueEval(async () => {
      const payload: Record<string, unknown> = { op: "evaluate", source, sourceName };
      if (descriptor) {
        payload.sourceDescriptor = descriptor;
      }
      const res = await this.sendRpc(payload, "eval");
      const validated = validateEvalResult(res);
      if (!validated) {
        const err = new MdlListenerError(
          "INVALID_PROTOCOL_PAYLOAD",
          "Listener evaluate response failed runtime schema validation."
        );
        this.failSessionTerminal(err);
        throw err;
      }
      return validated;
    });
  }

  async load(relPath: string): Promise<ListenerEvalResult> {
    if (this.state === "starting" && !this.handle) {
      await this.start();
    }
    return this.enqueueEval(async () => {
      const res = await this.sendRpc({ op: "load", path: relPath }, "eval");
      const validated = validateEvalResult(res);
      if (!validated) {
        const err = new MdlListenerError(
          "INVALID_PROTOCOL_PAYLOAD",
          "Listener load response failed runtime schema validation."
        );
        this.failSessionTerminal(err);
        throw err;
      }
      return validated;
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
    const res = await this.sendRpcWithTimeout(
      { op: "interrupt" },
      "control",
      this.controlTimeoutMs,
      "CONTROL_TIMEOUT"
    );
    return { interrupted: Boolean(res.interrupted) };
  }

  async sendInput(
    data: string,
    eof: boolean = false,
    requestId?: string
  ): Promise<{ accepted: boolean }> {
    if (
      !this.handle ||
      this.terminalFailureError ||
      this.state === "stopped" ||
      this.state === "failed" ||
      this.state === "stopping"
    ) {
      throw new MdlListenerError("SESSION_NOT_READY", "Listener session is not active.");
    }
    const bytes = Buffer.byteLength(data, "utf8");
    if (bytes > MAX_PENDING_INPUT_BYTES) {
      throw new MdlListenerError(
        "INPUT_BUFFER_FULL",
        `Input chunk (${bytes} bytes) exceeds ${MAX_PENDING_INPUT_BYTES}-byte limit.`
      );
    }
    const targetReqId = requestId ?? this.activeEvalRequestId;
    const payload: Record<string, unknown> = { op: "inputResponse", data, eof };
    if (targetReqId) {
      payload.requestId = targetReqId;
    }
    const res = await this.sendRpcWithTimeout(
      payload,
      "control",
      this.controlTimeoutMs,
      "CONTROL_TIMEOUT"
    );
    return { accepted: Boolean(res.accepted) };
  }

  async shutdown(): Promise<void> {
    if (this.exited || (!this.handle && (this.state === "stopped" || this.state === "failed"))) {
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

    const waitExit = this.exitPromise ?? Promise.resolve();
    try {
      await this.sendRpcWithTimeout(
        { op: "shutdown" },
        "control",
        this.shutdownTimeoutMs,
        "SHUTDOWN_TIMEOUT"
      );
      await Promise.race([
        waitExit,
        new Promise<void>((resolve) => setTimeout(resolve, this.shutdownTimeoutMs)),
      ]);
    } catch {
      // Fall through to forced process-tree termination
    }

    if (!this.exited) {
      await this.killProcessTreeBestEffort();
      await Promise.race([
        waitExit,
        new Promise<void>((resolve) => setTimeout(resolve, EXIT_AFTER_KILL_TIMEOUT_MS)),
      ]);
    }

    if (!this.exited) {
      const err = new MdlListenerError(
        "TERMINATION_FAILED",
        `Listener subprocess (pid=${String(this.handle.pid)}) did not confirm exit after forced termination.`
      );
      this.terminalFailureError = err;
      this.setState("failed");
      throw err;
    }
    if (this.state !== "failed") {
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
      if (pending.kind === "control" && this.pendingControlCount > 0) {
        this.pendingControlCount--;
      }
      pending.reject(err);
    }
  }
}
