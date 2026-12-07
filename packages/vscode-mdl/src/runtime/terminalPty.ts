import * as path from "node:path";
import type * as vscode from "vscode";
import {
  ExecutionMode,
  ExecutionOutcome,
  MdlRuntimeRunner,
  RunningSession,
  RuntimeConfig,
} from "@mdl-tools/runtime";

const MAX_TERMINAL_LINE_BUF = 16 * 1024;
export const EXECUTION_COMPLETE_HINT =
  "[mdl-runtime] Execution complete. Close this terminal when finished.\n";

export type TerminalLifecycleState = "pending" | "running" | "completed" | "closed";

export interface TerminalDiagnosticSink {
  nextGeneration(): number;
  clearAll(): void;
  publishIfCurrent(
    gen: number,
    diags: ExecutionOutcome["diagnostics"],
    diagnosticBaseDir: string,
    fallbackUri: vscode.Uri
  ): void;
}

export interface PtyEmitter<T> {
  readonly event: vscode.Event<T>;
  fire(data: T): void;
  dispose(): void;
}

export interface ExecutionPtyHooks {
  isTrusted: () => boolean;
  readRuntimeConfig: () => RuntimeConfig;
  createFileUri: (fsPath: string) => vscode.Uri;
  createWriteEmitter: () => PtyEmitter<string>;
  createCloseEmitter: () => PtyEmitter<number | void>;
  onStateChange?: (state: TerminalLifecycleState) => void;
}

export interface ExecutionPtyHandle {
  readonly pty: vscode.Pseudoterminal;
  readonly outcome: Promise<ExecutionOutcome>;
  getState(): TerminalLifecycleState;
}

export function toTerminalLines(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

export function createExecutionPty(
  runner: MdlRuntimeRunner,
  entryFile: string,
  workingDirectory: string,
  mode: ExecutionMode,
  args: string[],
  env: Record<string, string> | undefined,
  diagManager: TerminalDiagnosticSink,
  hooks: ExecutionPtyHooks
): ExecutionPtyHandle {
  const runtimeCfg = hooks.readRuntimeConfig();
  const writeEmitter = hooks.createWriteEmitter();
  const closeEmitter = hooks.createCloseEmitter();
  const myGen = diagManager.nextGeneration();
  const diagnosticBaseDir = mode === "fload-loader" ? workingDirectory : path.dirname(entryFile);
  let state: TerminalLifecycleState = "pending";
  let session: RunningSession | undefined;
  let lineBuf = "";
  let settled = false;
  let disposed = false;
  let pendingCr = false;

  const setState = (next: TerminalLifecycleState): void => {
    state = next;
    hooks.onStateChange?.(next);
  };

  const emitChunk = (chunk: string): void => {
    let text = chunk;
    if (pendingCr) {
      pendingCr = false;
      text = "\r" + text;
    }
    if (text.endsWith("\r")) {
      pendingCr = true;
      text = text.slice(0, -1);
    }
    if (text.length > 0) {
      emitWrite(toTerminalLines(text));
    }
  };

  const flushPendingCr = (): void => {
    if (pendingCr) {
      pendingCr = false;
      emitWrite("\r");
    }
  };

  const emitWrite = (text: string): void => {
    if (!disposed) {
      writeEmitter.fire(text);
    }
  };

  const disposeEmitters = (): void => {
    if (disposed) return;
    disposed = true;
    writeEmitter.dispose();
    closeEmitter.dispose();
  };

  let resolveOutcome!: (outcome: ExecutionOutcome) => void;
  const outcomePromise = new Promise<ExecutionOutcome>((resolve) => {
    resolveOutcome = resolve;
  });

  const resolveOnce = (outcome: ExecutionOutcome): void => {
    if (settled) return;
    settled = true;
    resolveOutcome(outcome);
  };

  const pty: vscode.Pseudoterminal = {
    onDidWrite: writeEmitter.event,
    onDidClose: closeEmitter.event,
    open: () => {
      if (state !== "pending") return;
      if (!hooks.isTrusted()) {
        const msg = "Execution refused: workspace is not trusted or file is not local.";
        emitWrite(toTerminalLines(`[mdl-runtime] ${msg}\n${EXECUTION_COMPLETE_HINT}`));
        setState("completed");
        resolveOnce({
          sessionId: "untrusted-refused",
          status: "infrastructure-failure",
          exitCode: null,
          signal: null,
          stdout: "",
          stderr: msg,
          outputTruncated: false,
          diagnostics: [],
          durationMs: 0,
          errorMessage: msg,
        });
        return;
      }

      emitWrite(toTerminalLines(`[mdl-runtime] Starting (${mode}): ${entryFile}\n`));
      diagManager.clearAll();
      try {
        session = runner.start({
          entryFile,
          workingDirectory,
          mode,
          args,
          env,
          runtime: runtimeCfg,
          onStdout: emitChunk,
          onStderr: emitChunk,
        });
        setState("running");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        emitWrite(toTerminalLines(`[mdl-runtime] Launch failed: ${msg}\n${EXECUTION_COMPLETE_HINT}`));
        setState("completed");
        resolveOnce({
          sessionId: "launch-failed",
          status: "infrastructure-failure",
          exitCode: null,
          signal: null,
          stdout: "",
          stderr: msg,
          outputTruncated: false,
          diagnostics: [],
          durationMs: 0,
          errorMessage: msg,
        });
        return;
      }

      void session.done.then((outcome: ExecutionOutcome) => {
        flushPendingCr();
        session = undefined;
        lineBuf = "";
        diagManager.publishIfCurrent(
          myGen,
          outcome.diagnostics,
          diagnosticBaseDir,
          hooks.createFileUri(entryFile)
        );
        if (state === "running") {
          setState("completed");
          emitWrite(
            toTerminalLines(
              `\n[mdl-runtime] Finished: status=${outcome.status}, exitCode=${outcome.exitCode ?? "null"} (${outcome.durationMs}ms)\n${EXECUTION_COMPLETE_HINT}`
            )
          );
        }
        resolveOnce(outcome);
      });
    },
    close: () => {
      if (state === "closed") return;
      const prevState = state;
      const activeSession = session;
      session = undefined;
      lineBuf = "";
      setState("closed");

      if (prevState === "running" && activeSession) {
        activeSession.cancel();
      } else if (prevState === "pending") {
        resolveOnce({
          sessionId: "closed-before-open",
          status: "cancelled",
          exitCode: null,
          signal: null,
          stdout: "",
          stderr: "",
          outputTruncated: false,
          diagnostics: [],
          durationMs: 0,
        });
      }
      disposeEmitters();
    },
    handleInput: (data: string) => {
      if (state !== "running" || !session) return;
      if (data === "\x03") {
        session.cancel();
        emitWrite("^C\r\n");
        return;
      }
      if (data === "\x04") {
        session.endStdin();
        return;
      }
      if (data === "\r") {
        emitWrite("\r\n");
        session.writeStdin(lineBuf + "\n");
        lineBuf = "";
        return;
      }
      if (data === "\x7f") {
        if (lineBuf.length > 0) {
          lineBuf = lineBuf.slice(0, -1);
          emitWrite("\b \b");
        }
        return;
      }
      if (lineBuf.length + data.length <= MAX_TERMINAL_LINE_BUF) {
        lineBuf += data;
        emitWrite(data);
      }
    },
  };

  return {
    pty,
    outcome: outcomePromise,
    getState: () => state,
  };
}
