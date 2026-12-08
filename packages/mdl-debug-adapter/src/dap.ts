import * as fs from "node:fs";
import * as path from "node:path";
import {
  DebugLaunchMode,
  DebugProtocolEvent,
  MdlDebugClient,
  RuntimeConfig,
  detectExecutionModeFromFirstLine,
} from "@mdl-tools/runtime";

export interface DapMessage {
  seq: number;
  type: "request" | "response" | "event";
}

export interface DapRequest extends DapMessage {
  type: "request";
  command: string;
  arguments?: Record<string, unknown>;
}

export interface DapResponse extends DapMessage {
  type: "response";
  request_seq: number;
  success: boolean;
  command: string;
  message?: string;
  body?: Record<string, unknown>;
}

export interface DapEvent extends DapMessage {
  type: "event";
  event: string;
  body?: Record<string, unknown>;
}

export interface MdlLaunchArguments {
  program?: string;
  rootDir?: string;
  cwd?: string;
  mode?: DebugLaunchMode;
  stopOnEntry?: boolean;
  racketPath?: string;
  mdlRacketPath?: string;
}

export type DebugClientFactory = (
  rootDir: string,
  config: RuntimeConfig
) => MdlDebugClient;

const MAIN_THREAD_ID = 1;
const MAX_FIRST_LINE_BYTES = 4096;
const MAX_OUTPUT_CHUNK_CHARS = 32_768;

function chunkTextUtf16Safe(text: string, maxChars = MAX_OUTPUT_CHUNK_CHARS): string[] {
  if (text.length <= maxChars) {
    return [text];
  }
  const chunks: string[] = [];
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(offset + maxChars, text.length);
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        end -= 1;
      }
    }
    if (end <= offset) {
      end = Math.min(offset + maxChars, text.length);
    }
    chunks.push(text.slice(offset, end));
    offset = end;
  }
  return chunks;
}

export function detectDebugModeFromFile(entryFile: string): DebugLaunchMode {
  const fd = fs.openSync(entryFile, "r");
  try {
    const buf = Buffer.allocUnsafe(MAX_FIRST_LINE_BYTES);
    const bytesRead = fs.readSync(fd, buf, 0, MAX_FIRST_LINE_BYTES, 0);
    const prefix = buf.subarray(0, bytesRead).toString("utf8");
    const firstLine = prefix.split(/\r?\n/, 1)[0] ?? "";
    return detectExecutionModeFromFirstLine(firstLine);
  } finally {
    fs.closeSync(fd);
  }
}

export class DapSession {
  private seq = 1;
  private client: MdlDebugClient | undefined;
  private offEvent: (() => void) | undefined;
  private offExit: (() => void) | undefined;
  private terminatedEmitted = false;

  constructor(
    private readonly sendMessage: (msg: DapResponse | DapEvent) => void,
    private readonly clientFactory: DebugClientFactory = (rootDir, config) =>
      new MdlDebugClient({ rootDir, config })
  ) {}

  public async handleRequest(req: DapRequest): Promise<void> {
    const args = req.arguments ?? {};
    try {
      switch (req.command) {
        case "initialize": {
          this.sendResponse(req, {
            supportsConfigurationDoneRequest: true,
            supportsTerminateRequest: true,
            supportsStepBack: false,
            supportsEvaluateForHovers: false,
            supportsSetVariable: false,
            supportsRestartFrame: false,
            supportsDelayedStackTraceLoading: false,
            supportsCompletionsRequest: false,
            supportsModulesRequest: false,
          });
          this.sendEvent("initialized");
          return;
        }
        case "launch": {
          const launchArgs = args as MdlLaunchArguments;
          const rawEntry = launchArgs.program;
          if (typeof rawEntry !== "string" || rawEntry.trim() === "") {
            this.sendError(req, "Launch requires 'program'");
            return;
          }
          const entryFile = path.resolve(rawEntry);
          const rootDir = path.resolve(
            launchArgs.rootDir ?? launchArgs.cwd ?? path.dirname(entryFile)
          );
          const mode: DebugLaunchMode =
            launchArgs.mode === "lang-mdl" || launchArgs.mode === "fload-loader"
              ? launchArgs.mode
              : detectDebugModeFromFile(entryFile);

          const config: RuntimeConfig = {
            racketPath:
              typeof launchArgs.racketPath === "string"
                ? launchArgs.racketPath
                : undefined,
            mdlRacketPath:
              typeof launchArgs.mdlRacketPath === "string"
                ? launchArgs.mdlRacketPath
                : undefined,
          };

          const client = this.clientFactory(rootDir, config);
          this.client = client;
          this.offEvent = client.onEvent((ev) => this.forwardEvent(ev));
          this.offExit = client.onExit((info) => {
            if (!this.terminatedEmitted) {
              this.terminatedEmitted = true;
              this.sendEvent("exited", { exitCode: info.code ?? 1 });
              this.sendEvent("terminated");
            }
          });

          await client.start();
          await client.launch({
            mode,
            rootDir,
            entryFile,
            stopOnEntry: Boolean(launchArgs.stopOnEntry),
          });
          this.sendResponse(req, {});
          return;
        }
        case "setBreakpoints": {
          const client = this.requireClient();
          const sourceObj = (args.source ?? {}) as { path?: unknown };
          const sourcePath =
            typeof sourceObj.path === "string" ? sourceObj.path : "";
          const rawBps = Array.isArray(args.breakpoints) ? args.breakpoints : [];
          const lines: number[] = [];
          for (const bp of rawBps) {
            if (
              bp &&
              typeof bp === "object" &&
              typeof (bp as { line?: unknown }).line === "number"
            ) {
              lines.push((bp as { line: number }).line);
            }
          }
          const resolved = await client.setBreakpoints(sourcePath, lines);
          this.sendResponse(req, {
            breakpoints: resolved.map((bp) => ({
              verified: bp.verified,
              line: bp.line,
              source: { path: bp.source, name: path.basename(bp.source) },
              message: bp.message,
            })),
          });
          return;
        }
        case "configurationDone": {
          const client = this.requireClient();
          await client.configurationDone();
          this.sendResponse(req, {});
          return;
        }
        case "threads": {
          this.sendResponse(req, {
            threads: [{ id: MAIN_THREAD_ID, name: "MDL Main Thread" }],
          });
          return;
        }
        case "stackTrace": {
          const client = this.requireClient();
          const startFrame =
            typeof args.startFrame === "number" ? args.startFrame : 0;
          const levels = typeof args.levels === "number" ? args.levels : 50;
          const res = await client.stackTrace(startFrame, levels);
          this.sendResponse(req, {
            stackFrames: res.frames.map((f) => ({
              id: f.id,
              name: f.name,
              source: f.source
                ? { name: path.basename(f.source), path: f.source }
                : undefined,
              line: f.line ?? 0,
              column: f.column ?? 0,
              presentationHint:
                f.attribution === "original" ? "normal" : "subtle",
            })),
            totalFrames: res.totalFrames,
          });
          return;
        }
        case "scopes": {
          const client = this.requireClient();
          const frameId = typeof args.frameId === "number" ? args.frameId : 0;
          const scopes = await client.scopes(frameId);
          this.sendResponse(req, {
            scopes: scopes.map((s) => ({
              name: s.name,
              variablesReference: s.variablesReference,
              expensive: s.expensive,
            })),
          });
          return;
        }
        case "variables": {
          const client = this.requireClient();
          const variablesReference =
            typeof args.variablesReference === "number"
              ? args.variablesReference
              : 0;
          const start = typeof args.start === "number" ? args.start : 0;
          const count = typeof args.count === "number" ? args.count : 100;
          const res = await client.variables(variablesReference, start, count);
          this.sendResponse(req, {
            variables: res.variables.map((v) => ({
              name: v.name,
              value: v.value,
              type: v.type,
              variablesReference: v.variablesReference,
            })),
          });
          return;
        }
        case "continue": {
          const client = this.requireClient();
          await client.continueExecution();
          this.sendResponse(req, { allThreadsContinued: true });
          return;
        }
        case "next": {
          const client = this.requireClient();
          await client.stepOver();
          this.sendResponse(req, {});
          return;
        }
        case "stepIn": {
          const client = this.requireClient();
          await client.stepIn();
          this.sendResponse(req, {});
          return;
        }
        case "stepOut": {
          const client = this.requireClient();
          await client.stepOut();
          this.sendResponse(req, {});
          return;
        }
        case "pause": {
          const client = this.requireClient();
          await client.pause();
          this.sendResponse(req, {});
          return;
        }
        case "terminate":
        case "disconnect": {
          if (this.client) {
            await this.client.terminate();
            this.cleanup();
          }
          this.sendResponse(req, {});
          return;
        }
        default: {
          this.sendError(req, `Unsupported DAP command: ${req.command}`);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.sendError(req, message);
    }
  }

  public async dispose(): Promise<void> {
    if (this.client) {
      await this.client.terminate();
    }
    this.cleanup();
  }

  private cleanup(): void {
    this.offEvent?.();
    this.offExit?.();
    this.offEvent = undefined;
    this.offExit = undefined;
    this.client = undefined;
  }

  private requireClient(): MdlDebugClient {
    if (!this.client) {
      throw new Error("Debug session has not been launched");
    }
    return this.client;
  }

  private forwardEvent(ev: DebugProtocolEvent): void {
    switch (ev.event) {
      case "output": {
        const category = ev.stream === "stderr" ? "stderr" : "stdout";
        for (const chunk of chunkTextUtf16Safe(ev.text)) {
          this.sendEvent("output", {
            category,
            output: chunk,
          });
        }
        return;
      }
      case "stopped":
        this.sendEvent("stopped", {
          reason: ev.reason,
          threadId: MAIN_THREAD_ID,
          allThreadsStopped: true,
          ...(ev.message ? { text: ev.message } : {}),
        });
        return;
      case "continued":
        this.sendEvent("continued", {
          threadId: MAIN_THREAD_ID,
          allThreadsContinued: true,
        });
        return;
      case "breakpoint":
        this.sendEvent("breakpoint", {
          reason: "changed",
          breakpoint: {
            verified: ev.breakpoint.verified,
            line: ev.breakpoint.line,
            source: {
              path: ev.breakpoint.source,
              name: path.basename(ev.breakpoint.source),
            },
            message: ev.breakpoint.message,
          },
        });
        return;
      case "exited":
        this.sendEvent("exited", { exitCode: ev.exitCode });
        return;
      case "terminated":
        if (!this.terminatedEmitted) {
          this.terminatedEmitted = true;
          this.sendEvent("terminated");
        }
        return;
      default:
        return;
    }
  }

  private sendResponse(
    req: DapRequest,
    body: Record<string, unknown>
  ): void {
    this.sendMessage({
      seq: this.seq++,
      type: "response",
      request_seq: req.seq,
      success: true,
      command: req.command,
      body,
    });
  }

  private sendError(req: DapRequest, message: string): void {
    this.sendMessage({
      seq: this.seq++,
      type: "response",
      request_seq: req.seq,
      success: false,
      command: req.command,
      message,
    });
  }

  private sendEvent(event: string, body?: Record<string, unknown>): void {
    this.sendMessage({
      seq: this.seq++,
      type: "event",
      event,
      ...(body ? { body } : {}),
    });
  }
}
