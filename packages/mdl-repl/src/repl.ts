import * as fs from "node:fs";
import * as path from "node:path";
import { classifyListenerInput, type ListenerInputClassification } from "@mdl-tools/analysis";
import type {
  ListenerCapabilities,
  ListenerEvalResult,
  ListenerOutputEvent,
  ListenerState,
  ListenerWaitingForInputEvent,
  RuntimeConfig,
  SourceDescriptor,
} from "@mdl-tools/runtime";
import { MAX_PENDING_INPUT_BYTES } from "@mdl-tools/runtime";
import {
  COMMAND_HELP,
  CONTINUATION_PROMPT,
  formatBanner,
  formatError,
  formatEvalResult,
  LANG_MODULE_HINT,
  NOTE_PREFIX,
  PRIMARY_PROMPT,
} from "./format";

/** The subset of `MdlListenerSession` the REPL depends on (injectable for tests). */
export interface ReplSession {
  start(): Promise<ListenerCapabilities>;
  evaluate(source: string, sourceOrDescriptor?: string | SourceDescriptor): Promise<ListenerEvalResult>;
  load(relPath: string): Promise<ListenerEvalResult>;
  interrupt(): Promise<{ interrupted: boolean }>;
  sendInput(data: string, eof?: boolean, requestId?: string): Promise<{ accepted: boolean }>;
  shutdown(): Promise<void>;
  dispose(): void;
  getState(): ListenerState;
  onOutput(listener: (event: ListenerOutputEvent) => void): () => void;
  onWaitingForInput(listener: (event: ListenerWaitingForInputEvent) => void): () => void;
  onExit(listener: (info: { code: number | null; signal: NodeJS.Signals | null }) => void): () => void;
}

export interface ReplIO {
  /** REPL output: banner, results, notes, diagnostics, and program stdout. */
  stdout(text: string): void;
  /** Program stderr and startup failures. */
  stderr(text: string): void;
  /** Show a prompt (may be a no-op, e.g. with --no-prompt). */
  prompt(text: string): void;
  /**
   * Optional flow control: stop delivering input lines (called when the
   * type-ahead queue reaches its high-water mark) and resume (once drained).
   */
  pauseInput?(): void;
  resumeInput?(): void;
}

export type SessionFactory = (rootDir: string, config: RuntimeConfig) => ReplSession;

export interface MdlReplOptions {
  rootDir: string;
  config: RuntimeConfig;
  showTypes: boolean;
  banner: boolean;
  io: ReplIO;
  createSession: SessionFactory;
  /** True when attached to an interactive terminal (affects hint text only). */
  interactiveTty?: boolean;
}

/** Maximum accumulated source for one REPL input (stays below the 1 MiB request limit). */
export const MAX_REPL_INPUT_BYTES = 1024 * 1024 - 64 * 1024;
/** Type-ahead queue length at which input is paused (when the IO supports it). */
export const PENDING_HIGH_WATER = 256;
/** Queue length below which paused input is resumed. */
export const PENDING_LOW_WATER = 64;
/**
 * Hard bound on queued lines. Only reachable when the IO cannot pause input
 * (or delivers a large already-buffered chunk after pausing); overflow is
 * reported, never silent.
 */
export const MAX_PENDING_LINES = 131072;

type Phase = "init" | "starting" | "idle" | "busy-eval" | "busy-control" | "closing" | "closed";

const EOF_MARK = Symbol("eof");
type PendingItem = string | typeof EOF_MARK;

function errorCode(err: unknown): string {
  if (err && typeof err === "object" && "code" in err && typeof err.code === "string") {
    return err.code;
  }
  return "ERROR";
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Classify listener input; if the static classifier fails (e.g. on
 * pathological input), treat the text as complete so the authoritative MDL
 * reader decides instead of the REPL waiting or crashing.
 */
function classify(text: string): ListenerInputClassification {
  try {
    return classifyListenerInput(text);
  } catch {
    return { kind: "complete", langLine: /^\s*#lang\b/.test(text), readerUncertain: true };
  }
}

function isPositiveInteger(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
}

/**
 * Line-oriented MDL REPL over a persistent listener session.
 *
 * Input routing is explicit and state based:
 * - idle: a line starting with ':' in column 0 (with no incomplete form
 *   pending) is a REPL command; anything else is MDL source, accumulated
 *   until the shared CST classifier reports it complete.
 * - evaluating: lines are queued and delivered one per `waitingForInput`
 *   request to the running program; lines it does not consume are processed
 *   as REPL input once the evaluation finishes. Exactly ':interrupt' and
 *   ':eof' are handled immediately instead.
 */
export class MdlRepl {
  private phase: Phase = "init";
  private session: ReplSession | undefined;
  private detachSession: Array<() => void> = [];
  private sessionEnded: string | undefined;
  private continuation = "";
  private readonly pending: PendingItem[] = [];
  private pendingOverflowWarned = false;
  private inputPaused = false;
  private stdinEnded = false;
  private waitingRequest: { requestId?: string } | undefined;
  private delivering = false;
  private interruptRequested = false;
  private atLineStart = true;
  private showTypes: boolean;
  private readonly closedPromise: Promise<number>;
  private resolveClosed: (code: number) => void = () => undefined;

  constructor(private readonly opts: MdlReplOptions) {
    this.showTypes = opts.showTypes;
    this.closedPromise = new Promise<number>((resolve) => {
      this.resolveClosed = resolve;
    });
  }

  /** Resolves with the process exit code once the REPL has shut down. */
  get closed(): Promise<number> {
    return this.closedPromise;
  }

  getPhase(): Phase {
    return this.phase;
  }

  // ---------------------------------------------------------------- output

  private out(text: string): void {
    if (text.length === 0) return;
    this.opts.io.stdout(text);
    this.atLineStart = text.endsWith("\n");
  }

  private errOut(text: string): void {
    if (text.length === 0) return;
    this.opts.io.stderr(text);
    this.atLineStart = text.endsWith("\n");
  }

  private freshLine(): void {
    if (!this.atLineStart) this.out("\n");
  }

  private note(message: string): void {
    this.freshLine();
    this.out(`${NOTE_PREFIX}${message}\n`);
  }

  private error(code: string, message: string): void {
    this.freshLine();
    this.out(formatError(code, message));
  }

  private showPrompt(): void {
    if (this.phase !== "idle") return;
    this.opts.io.prompt(this.continuation.length > 0 ? CONTINUATION_PROMPT : PRIMARY_PROMPT);
    // The user's input (echoed by the terminal or comint) ends the prompt line.
    this.atLineStart = true;
  }

  // ------------------------------------------------------------- lifecycle

  /** Start the first session. Returns false (and closes with exit code 1) on failure. */
  async start(): Promise<boolean> {
    if (this.phase !== "init") return this.phase !== "closed";
    this.phase = "starting";
    const ok = await this.openSession(true);
    if (this.phase !== "starting") return ok;
    if (!ok) {
      await this.close(1);
      return false;
    }
    this.becomeIdle();
    return true;
  }

  private async openSession(printBanner: boolean): Promise<boolean> {
    const session = this.opts.createSession(this.opts.rootDir, this.opts.config);
    this.session = session;
    this.sessionEnded = undefined;
    this.detachSession = [
      session.onOutput((ev) => {
        if (this.session !== session) return;
        if (ev.stream === "stderr") this.errOut(ev.text);
        else this.out(ev.text);
      }),
      session.onWaitingForInput((ev) => {
        if (this.session !== session || this.phase !== "busy-eval") return;
        this.waitingRequest = { requestId: ev.requestId };
        this.pumpInput();
      }),
      session.onExit((info) => {
        if (this.session !== session) return;
        if (this.phase === "closing" || this.phase === "closed" || this.phase === "busy-control") return;
        this.sessionEnded = `listener process exited (code=${String(info.code)}, signal=${String(info.signal)})`;
        if (this.phase === "idle") {
          this.note(`${this.sessionEnded}; type :reset to start a new session or :quit to exit.`);
          this.showPrompt();
        }
      }),
    ];
    try {
      const caps = await session.start();
      if (printBanner && this.opts.banner) this.out(formatBanner(this.opts.rootDir, caps));
      return true;
    } catch (err) {
      this.sessionEnded = errorMessage(err);
      this.freshLine();
      this.errOut(
        `mdl-repl: failed to start the MDL listener: ${errorMessage(err)}\n` +
          "mdl-repl: run 'mdl-repl --check' to diagnose; use --racket or --mdl-racket-path to select a runtime.\n"
      );
      return false;
    }
  }

  private detach(): void {
    for (const d of this.detachSession) d();
    this.detachSession = [];
  }

  /** Shut down the listener (bounded, with forced termination) and resolve `closed`. */
  async close(code = 0): Promise<number> {
    if (this.phase === "closing" || this.phase === "closed") return this.closedPromise;
    this.phase = "closing";
    const session = this.session;
    this.detach();
    if (session) {
      try {
        await session.shutdown();
      } catch {
        session.dispose();
      }
    }
    this.freshLine();
    this.phase = "closed";
    this.resolveClosed(code);
    return this.closedPromise;
  }

  /** Synchronous last-resort cleanup (process 'exit' hook). */
  disposeNow(): void {
    const session = this.session;
    if (session && session.getState() !== "stopped" && session.getState() !== "failed") {
      session.dispose();
    }
  }

  private becomeIdle(): void {
    this.phase = "idle";
    this.interruptRequested = false;
    this.waitingRequest = undefined;
    this.continueIdle();
  }

  /** Process queued input while idle, then prompt (or finish at end of input). */
  private continueIdle(): void {
    while (this.phase === "idle") {
      const item = this.dequeue();
      if (item === undefined) {
        if (this.stdinEnded) {
          this.endOfInput();
        } else {
          // Prompt only when the REPL is really waiting for input: a prompt
          // between queued lines would tell a frontend (comint) the REPL is
          // idle while queued evaluations are still running.
          this.showPrompt();
        }
        return;
      }
      if (item === EOF_MARK) continue; // EOF meant for a program that has finished
      this.processIdleLine(item);
    }
  }

  private endOfInput(): void {
    if (this.continuation.trim().length > 0) {
      // Let the authoritative MDL reader diagnose the unfinished form.
      const source = this.continuation;
      this.continuation = "";
      this.startEval(source, "<listener>");
      // No session to evaluate it (the error was reported): nothing else can
      // happen once input has ended.
      if (this.phase === "idle") void this.close(1);
      return;
    }
    void this.close(0);
  }

  // ----------------------------------------------------------------- input

  /** Handle one input line (without its line terminator). */
  handleLine(line: string): void {
    switch (this.phase) {
      case "closing":
      case "closed":
        return;
      case "busy-eval":
        if (line === ":interrupt") {
          this.requestInterrupt();
          return;
        }
        this.enqueue(line === ":eof" ? EOF_MARK : line);
        this.pumpInput();
        return;
      case "idle":
        this.processIdleLine(line);
        if (this.phase === "idle") this.continueIdle();
        return;
      default:
        this.enqueue(line);
    }
  }

  /** Standard input reached end of file. */
  handleEof(): void {
    if (this.stdinEnded) return;
    this.stdinEnded = true;
    if (this.phase === "busy-eval") this.pumpInput();
    else if (this.phase === "idle") this.continueIdle();
  }

  /** SIGINT / Ctrl-C. */
  handleInterrupt(): void {
    if (this.phase === "busy-eval") {
      this.requestInterrupt();
      return;
    }
    if (this.phase !== "idle") return;
    if (this.continuation.length > 0) {
      this.continuation = "";
      this.note("incomplete input discarded");
    } else if (this.opts.interactiveTty) {
      this.note("(type :quit or press Ctrl-D to exit)");
    } else {
      // Non-interactive frontends already show a prompt; printing another
      // would only duplicate it.
      return;
    }
    this.showPrompt();
  }

  private enqueue(item: PendingItem): void {
    if (this.pending.length >= MAX_PENDING_LINES) {
      if (!this.pendingOverflowWarned) {
        this.pendingOverflowWarned = true;
        this.error("INPUT_QUEUE_FULL", `More than ${MAX_PENDING_LINES} lines typed ahead; further input discarded.`);
      }
      return;
    }
    this.pendingOverflowWarned = false;
    this.pending.push(item);
    if (!this.inputPaused && this.pending.length >= PENDING_HIGH_WATER && this.opts.io.pauseInput) {
      this.inputPaused = true;
      this.opts.io.pauseInput();
    }
  }

  private dequeue(): PendingItem | undefined {
    const item = this.pending.shift();
    if (this.inputPaused && this.pending.length < PENDING_LOW_WATER) {
      this.inputPaused = false;
      this.opts.io.resumeInput?.();
    }
    return item;
  }

  private requestInterrupt(): void {
    const session = this.session;
    if (!session) return;
    if (this.interruptRequested) {
      this.note("interrupt already requested");
      return;
    }
    this.interruptRequested = true;
    session.interrupt().catch((err: unknown) => {
      this.error("INTERRUPT_FAILED", errorMessage(err));
    });
  }

  private pumpInput(): void {
    const session = this.session;
    if (!session || this.phase !== "busy-eval" || !this.waitingRequest) return;
    if (this.delivering || this.interruptRequested) return;
    let item: PendingItem | undefined = this.pending[0];
    let fromQueue = true;
    if (item === undefined) {
      if (!this.stdinEnded) return;
      item = EOF_MARK;
      fromQueue = false;
    }
    if (fromQueue) this.dequeue();
    const isEof = item === EOF_MARK;
    const data = isEof ? "" : `${String(item)}\n`;
    if (Buffer.byteLength(data, "utf8") > MAX_PENDING_INPUT_BYTES) {
      // The protocol cannot carry it; report and offer the next line instead.
      this.error(
        "INPUT_TOO_LARGE",
        `Input line exceeds the ${MAX_PENDING_INPUT_BYTES}-byte program input limit and was discarded.`
      );
      this.pumpInput();
      return;
    }
    const request = this.waitingRequest;
    this.waitingRequest = undefined;
    this.delivering = true;
    const delivered = item;
    session.sendInput(data, isEof, request.requestId).then(
      () => {
        this.delivering = false;
        this.pumpInput();
      },
      (err: unknown) => {
        this.delivering = false;
        const code = errorCode(err);
        if (code === "NOT_WAITING_FOR_INPUT" || code === "STALE_REQUEST_ID") {
          // The evaluation ended first: the line belongs to the REPL again.
          if (fromQueue) this.pending.unshift(delivered);
          if (this.phase === "idle") this.continueIdle();
          return;
        }
        this.error(code, `program input was not delivered: ${errorMessage(err)}`);
        // The program is presumably still waiting: keep the request so the
        // next line (or :eof / :interrupt) can still reach it.
        if (this.phase === "busy-eval" && this.session === session && !this.waitingRequest) {
          this.waitingRequest = request;
        }
      }
    );
  }

  private processIdleLine(line: string): void {
    if (this.continuation.length === 0 && line.startsWith(":")) {
      this.runCommand(line);
      return;
    }
    const candidate = this.continuation.length === 0 ? line : `${this.continuation}\n${line}`;
    if (Buffer.byteLength(candidate, "utf8") > MAX_REPL_INPUT_BYTES) {
      this.continuation = "";
      this.error("INPUT_TOO_LARGE", `Input exceeds ${MAX_REPL_INPUT_BYTES} bytes and was discarded.`);
      return;
    }
    const cls = classify(candidate);
    if (cls.kind === "empty") {
      this.continuation = "";
      return;
    }
    if (cls.kind === "incomplete") {
      this.continuation = candidate;
      return;
    }
    this.continuation = "";
    if (cls.langLine) {
      this.rejectLangSource();
      return;
    }
    this.startEval(candidate, "<listener>");
  }

  private rejectLangSource(): void {
    this.freshLine();
    this.out(
      formatError(
        "UNSUPPORTED_MODE",
        "'#lang mdl' module source cannot be evaluated in a persistent listener session."
      ) + LANG_MODULE_HINT
    );
  }

  // ------------------------------------------------------------ evaluation

  private requireSession(): ReplSession | undefined {
    if (!this.session || this.sessionEnded !== undefined) {
      this.error(
        "NO_SESSION",
        `The listener session has ended${this.sessionEnded ? ` (${this.sessionEnded})` : ""}. Type :reset to start a new session.`
      );
      return undefined;
    }
    return this.session;
  }

  private startEval(
    source: string,
    descriptor: string | SourceDescriptor,
    load?: { relPath: string; displayPath: string }
  ): void {
    const session = this.requireSession();
    if (!session) return;
    this.phase = "busy-eval";
    this.interruptRequested = false;
    this.waitingRequest = undefined;
    const request = load ? session.load(load.relPath) : session.evaluate(source, descriptor);
    request.then(
      (res) => {
        if (this.phase !== "busy-eval" || this.session !== session) return;
        this.freshLine();
        this.out(formatEvalResult(res, { showTypes: this.showTypes, loadedPath: load?.displayPath }));
        if (res.quit === true) {
          this.note("<QUIT> was evaluated; ending the listener session.");
          void this.close(0);
          return;
        }
        this.becomeIdle();
      },
      (err: unknown) => {
        if (this.phase !== "busy-eval" || this.session !== session) return;
        this.error(errorCode(err), errorMessage(err));
        const state = session.getState();
        if (state === "failed" || state === "stopped") {
          this.sessionEnded = this.sessionEnded ?? errorMessage(err);
          this.note("The listener session has ended; type :reset to start a new session.");
        }
        this.becomeIdle();
      }
    );
  }

  // -------------------------------------------------------------- commands

  private runCommand(line: string): void {
    const m = /^:([A-Za-z-]+)(?:\s+([\s\S]*))?$/.exec(line);
    const name = m ? m[1].toLowerCase() : "";
    const arg = m && m[2] !== undefined ? m[2].trim() : "";
    switch (name) {
      case "help":
        this.freshLine();
        this.out(COMMAND_HELP);
        return;
      case "quit":
      case "exit":
        void this.close(0);
        return;
      case "reset":
        void this.reset();
        return;
      case "interrupt":
        this.note("no evaluation in progress");
        return;
      case "types":
        if (arg === "") this.showTypes = !this.showTypes;
        else if (arg === "on") this.showTypes = true;
        else if (arg === "off") this.showTypes = false;
        else {
          this.error("INVALID_COMMAND", "Usage: :types [on|off]");
          return;
        }
        this.note(`result types ${this.showTypes ? "on" : "off"}`);
        return;
      case "load":
        this.loadFile(arg);
        return;
      case "eval":
        this.evalJson(arg);
        return;
      default:
        this.error(
          "UNKNOWN_COMMAND",
          `Unknown REPL command '${line.split(/\s/, 1)[0]}'. Type :help. To evaluate MDL text starting with ':', indent it.`
        );
    }
  }

  private async reset(): Promise<void> {
    this.phase = "busy-control";
    this.continuation = "";
    const old = this.session;
    this.detach();
    this.session = undefined;
    if (old) {
      try {
        await old.shutdown();
      } catch (err) {
        old.dispose();
        this.note(`previous session did not shut down cleanly (${errorMessage(err)}); it was terminated.`);
      }
    }
    if (this.phase !== "busy-control") return;
    const ok = await this.openSession(false);
    if (this.phase !== "busy-control") return;
    if (ok) {
      this.note(`new listener session started (root: ${this.opts.rootDir}); previous state discarded.`);
    } else {
      this.note("could not start a new session; type :reset to retry or :quit to exit.");
    }
    this.becomeIdle();
  }

  private loadFile(arg: string): void {
    if (arg.length === 0) {
      this.error("INVALID_COMMAND", "Usage: :load FILE");
      return;
    }
    let name = arg;
    if (arg.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(arg);
        if (typeof parsed !== "string") throw new Error("not a string");
        name = parsed;
      } catch {
        this.error("INVALID_COMMAND", "Quoted :load file names must be JSON strings, e.g. :load \"my file.mud\".");
        return;
      }
    }
    if (name.includes("\0")) {
      this.error("INVALID_COMMAND", "File name contains a NUL character.");
      return;
    }
    const absolute = path.resolve(this.opts.rootDir, name);
    let realFile: string;
    let realRoot: string;
    try {
      realFile = fs.realpathSync.native(absolute);
      realRoot = fs.realpathSync.native(this.opts.rootDir);
    } catch {
      this.error("FILE_NOT_FOUND", `No such file: ${absolute}`);
      return;
    }
    const rel = path.relative(realRoot, realFile);
    if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      this.error(
        "PATH_ESCAPE",
        `${absolute} is outside the session root ${this.opts.rootDir}. Start mdl-repl with --root set to a directory containing it.`
      );
      return;
    }
    this.startEval("", "<listener>", { relPath: rel, displayPath: name });
  }

  private evalJson(arg: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(arg);
    } catch {
      this.error("INVALID_EVAL", "':eval' expects a JSON string or a JSON object with a 'source' string.");
      return;
    }
    let source: string;
    let descriptor: SourceDescriptor | string = "<editor>";
    if (typeof parsed === "string") {
      source = parsed;
    } else if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.source !== "string") {
        this.error("INVALID_EVAL", "':eval' object requires a string 'source'.");
        return;
      }
      for (const key of ["sourceName", "uri"]) {
        if (obj[key] !== undefined && typeof obj[key] !== "string") {
          this.error("INVALID_EVAL", `':eval' field '${key}' must be a string.`);
          return;
        }
      }
      for (const key of ["startLine", "startColumn"]) {
        if (obj[key] !== undefined && !isPositiveInteger(obj[key])) {
          this.error("INVALID_EVAL", `':eval' field '${key}' must be a positive integer.`);
          return;
        }
      }
      source = obj.source;
      const desc: SourceDescriptor = {
        sourceName: typeof obj.sourceName === "string" && obj.sourceName.length > 0 ? obj.sourceName : "<editor>",
      };
      if (isPositiveInteger(obj.startLine)) desc.startLine = obj.startLine;
      if (isPositiveInteger(obj.startColumn)) desc.startColumn = obj.startColumn;
      if (typeof obj.uri === "string") desc.uri = obj.uri;
      descriptor = desc;
    } else {
      this.error("INVALID_EVAL", "':eval' expects a JSON string or a JSON object with a 'source' string.");
      return;
    }
    if (Buffer.byteLength(source, "utf8") > MAX_REPL_INPUT_BYTES) {
      this.error("INPUT_TOO_LARGE", `Source exceeds ${MAX_REPL_INPUT_BYTES} bytes.`);
      return;
    }
    const cls = classify(source);
    if (cls.kind === "empty") return;
    if (cls.kind === "complete" && cls.langLine) {
      this.rejectLangSource();
      return;
    }
    this.startEval(source, descriptor);
  }
}
