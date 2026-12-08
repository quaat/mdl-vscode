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
const MAX_STACK_FRAMES = 200;
const MAX_VARIABLES_CAP = 1000;
const VARIABLE_PAGE_SIZE = 100;
const NAMED_SCOPE_NAMES = new Set(["Locals", "Globals", "OBLISTs"]);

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
  private exitedEmitted = false;
  private terminatedEmitted = false;
  private readonly namedScopeRefs = new Set<number>();
  private readonly canonicalToClientPath = new Map<string, string>();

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
          return;
        }
        case "launch": {
          const launchArgs = args as MdlLaunchArguments;
          const rawEntry = launchArgs.program;
          if (typeof rawEntry !== "string" || rawEntry.trim() === "") {
            this.sendError(req, "Launch requires 'program'");
            return;
          }
          this.exitedEmitted = false;
          this.terminatedEmitted = false;
          this.namedScopeRefs.clear();
          this.canonicalToClientPath.clear();
          this.recordClientPath(rawEntry);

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
            this.emitExitedOnce(info.code ?? 1);
            this.emitTerminatedOnce();
          });

          await client.start();
          await client.launch({
            mode,
            rootDir,
            entryFile,
            stopOnEntry: Boolean(launchArgs.stopOnEntry),
          });
          this.sendEvent("initialized");
          this.sendResponse(req, {});
          return;
        }
        case "setBreakpoints": {
          const client = this.requireClient();
          const sourceObj = (args.source ?? {}) as { path?: unknown };
          const sourcePath =
            typeof sourceObj.path === "string" ? sourceObj.path : "";
          if (sourcePath.trim() === "") {
            this.sendError(req, "setBreakpoints requires source.path");
            return;
          }
          this.recordClientPath(sourcePath);
          const rawBps = Array.isArray(args.breakpoints) ? args.breakpoints : [];
          const lines: number[] = [];
          const requestToValidIdx: number[] = [];
          for (const bp of rawBps) {
            if (
              bp &&
              typeof bp === "object" &&
              typeof (bp as { line?: unknown }).line === "number" &&
              Number.isFinite((bp as { line: number }).line)
            ) {
              requestToValidIdx.push(lines.length);
              lines.push((bp as { line: number }).line);
            } else {
              requestToValidIdx.push(-1);
            }
          }
          const resolved = await client.setBreakpoints(sourcePath, lines);
          const mappedBps = rawBps.map((_, idx) => {
            const validIdx = requestToValidIdx[idx];
            if (validIdx < 0) {
              return {
                verified: false,
                line: 0,
                source: { path: sourcePath, name: path.basename(sourcePath) },
                message: "Invalid breakpoint line",
              };
            }
            const bp = validIdx < resolved.length ? resolved[validIdx] : undefined;
            if (!bp) {
              return {
                verified: false,
                line: lines[validIdx],
                source: { path: sourcePath, name: path.basename(sourcePath) },
                message: "Runtime did not return breakpoint status",
              };
            }
            const clientPath = this.toClientPath(bp.source);
            return {
              verified: bp.verified,
              line: bp.line,
              source: { path: clientPath, name: path.basename(clientPath) },
              message: bp.message,
            };
          });
          this.sendResponse(req, {
            breakpoints: mappedBps,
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
            typeof args.startFrame === "number" && args.startFrame >= 0
              ? Math.floor(args.startFrame)
              : 0;
          const levels =
            typeof args.levels === "number" && args.levels > 0
              ? Math.min(Math.floor(args.levels), MAX_STACK_FRAMES)
              : MAX_STACK_FRAMES;
          const res = await client.stackTrace(startFrame, levels);
          this.sendResponse(req, {
            stackFrames: res.frames.map((f) => {
              const clientPath = f.source
                ? this.toClientPath(f.source)
                : undefined;
              return {
                id: f.id,
                name: f.name,
                source: clientPath
                  ? { name: path.basename(clientPath), path: clientPath }
                  : undefined,
                line: f.line ?? 0,
                column: f.column ?? 0,
                presentationHint:
                  f.attribution === "original" ? "normal" : "subtle",
              };
            }),
            totalFrames: res.totalFrames,
          });
          return;
        }
        case "scopes": {
          const client = this.requireClient();
          const frameId = typeof args.frameId === "number" ? args.frameId : 0;
          const scopes = await client.scopes(frameId);
          for (const s of scopes) {
            if (NAMED_SCOPE_NAMES.has(s.name)) {
              this.namedScopeRefs.add(s.variablesReference);
            }
          }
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
          const start =
            typeof args.start === "number" && args.start >= 0
              ? Math.floor(args.start)
              : 0;
          const requestedCount =
            typeof args.count === "number" && args.count > 0
              ? Math.min(Math.floor(args.count), MAX_VARIABLES_CAP)
              : MAX_VARIABLES_CAP;

          const collected: Array<{
            name: string;
            value: string;
            type: string;
            variablesReference: number;
          }> = [];
          let totalVariables = 0;
          let offset = start;
          while (collected.length < requestedCount) {
            const pageSize = Math.min(
              VARIABLE_PAGE_SIZE,
              requestedCount - collected.length
            );
            const res = await client.variables(
              variablesReference,
              offset,
              pageSize
            );
            totalVariables = res.totalVariables;
            if (res.variables.length === 0) {
              break;
            }
            for (const v of res.variables) {
              collected.push({
                name: v.name,
                value: v.value,
                type: v.type,
                variablesReference: v.variablesReference,
              });
            }
            offset += res.variables.length;
            if (offset >= totalVariables) {
              break;
            }
          }

          if (this.namedScopeRefs.has(variablesReference)) {
            collected.sort((a, b) => a.name.localeCompare(b.name));
          }
          const remaining = totalVariables - (start + collected.length);
          if (remaining > 0) {
            collected.push({
              name: "...",
              value: `${remaining} more not shown`,
              type: "info",
              variablesReference: 0,
            });
          }

          this.sendResponse(req, {
            variables: collected,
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
    this.namedScopeRefs.clear();
  }

  private recordClientPath(clientPath: string): void {
    const resolved = path.resolve(clientPath);
    if (resolved !== clientPath) {
      this.canonicalToClientPath.set(resolved, clientPath);
    }
    try {
      const canonical = fs.realpathSync(resolved);
      if (canonical !== clientPath) {
        this.canonicalToClientPath.set(canonical, clientPath);
      }
    } catch {
      // File may not exist yet on disk
    }
  }

  private toClientPath(runtimePath: string): string {
    return this.canonicalToClientPath.get(runtimePath) ?? runtimePath;
  }

  private emitExitedOnce(exitCode: number): void {
    if (!this.exitedEmitted) {
      this.exitedEmitted = true;
      this.sendEvent("exited", { exitCode });
    }
  }

  private emitTerminatedOnce(): void {
    if (!this.terminatedEmitted) {
      this.terminatedEmitted = true;
      this.sendEvent("terminated");
    }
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
        this.namedScopeRefs.clear();
        this.sendEvent("stopped", {
          reason: ev.reason,
          threadId: MAIN_THREAD_ID,
          allThreadsStopped: true,
          ...(ev.message ? { text: ev.message } : {}),
        });
        return;
      case "continued":
        this.namedScopeRefs.clear();
        this.sendEvent("continued", {
          threadId: MAIN_THREAD_ID,
          allThreadsContinued: true,
        });
        return;
      case "breakpoint": {
        const clientPath = this.toClientPath(ev.breakpoint.source);
        this.sendEvent("breakpoint", {
          reason: "changed",
          breakpoint: {
            verified: ev.breakpoint.verified,
            line: ev.breakpoint.line,
            source: {
              path: clientPath,
              name: path.basename(clientPath),
            },
            message: ev.breakpoint.message,
          },
        });
        return;
      }
      case "exited":
        this.emitExitedOnce(ev.exitCode);
        return;
      case "terminated":
        this.emitTerminatedOnce();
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
