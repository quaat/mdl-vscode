import * as path from "node:path";
import * as vscode from "vscode";
import {
  ExecutionMode,
  ExecutionOutcome,
  MdlRuntimeRunner,
  RunningSession,
} from "@mdl-tools/runtime";
import { assertTrustedLocalExecution, readUserScopedRuntimeConfig } from "./config";
import { RuntimeDiagnosticManager } from "./diagnostics";

const MAX_TERMINAL_LINE_BUF = 16 * 1024;

function toTerminalLines(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

export function runInTerminal(
  runner: MdlRuntimeRunner,
  title: string,
  entryFile: string,
  workingDirectory: string,
  mode: ExecutionMode,
  args: string[],
  env: Record<string, string> | undefined,
  diagManager: RuntimeDiagnosticManager
): Promise<ExecutionOutcome> {
  const runtimeCfg = readUserScopedRuntimeConfig();
  const writeEmitter = new vscode.EventEmitter<string>();
  const closeEmitter = new vscode.EventEmitter<number | void>();
  const myGen = diagManager.nextGeneration();
  const diagnosticBaseDir = mode === "fload-loader" ? workingDirectory : path.dirname(entryFile);
  let session: RunningSession | undefined;
  let lineBuf = "";
  let settled = false;

  const disposeEmitters = (): void => {
    writeEmitter.dispose();
    closeEmitter.dispose();
  };

  return new Promise((resolve) => {
    const resolveOnce = (outcome: ExecutionOutcome): void => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };

    const pty: vscode.Pseudoterminal = {
      onDidWrite: writeEmitter.event,
      onDidClose: closeEmitter.event,
      open: () => {
        if (!assertTrustedLocalExecution(vscode.Uri.file(entryFile))) {
          const msg = "Execution refused: workspace is not trusted or file is not local.";
          writeEmitter.fire(toTerminalLines(`[mdl-runtime] ${msg}\n`));
          closeEmitter.fire(1);
          disposeEmitters();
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
        writeEmitter.fire(toTerminalLines(`[mdl-runtime] Starting (${mode}): ${entryFile}\n`));
        diagManager.clearAll();
        try {
          session = runner.start({
            entryFile,
            workingDirectory,
            mode,
            args,
            env,
            runtime: runtimeCfg,
            onStdout: (chunk: string) => writeEmitter.fire(toTerminalLines(chunk)),
            onStderr: (chunk: string) => writeEmitter.fire(toTerminalLines(chunk)),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          writeEmitter.fire(toTerminalLines(`[mdl-runtime] Launch failed: ${msg}\n`));
          closeEmitter.fire(1);
          disposeEmitters();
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
          diagManager.publishIfCurrent(
            myGen,
            outcome.diagnostics,
            diagnosticBaseDir,
            vscode.Uri.file(entryFile)
          );
          writeEmitter.fire(
            toTerminalLines(
              `\n[mdl-runtime] Finished: status=${outcome.status}, exitCode=${outcome.exitCode ?? "null"} (${outcome.durationMs}ms)\n`
            )
          );
          closeEmitter.fire(outcome.exitCode ?? 1);
          disposeEmitters();
          resolveOnce(outcome);
        });
      },
      close: () => {
        if (session) {
          session.cancel();
        } else {
          disposeEmitters();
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
      },
      handleInput: (data: string) => {
        if (data === "\x03") {
          session?.cancel();
          writeEmitter.fire("^C\r\n");
          return;
        }
        if (data === "\x04") {
          session?.endStdin();
          return;
        }
        if (data === "\r") {
          writeEmitter.fire("\r\n");
          session?.writeStdin(lineBuf + "\n");
          lineBuf = "";
          return;
        }
        if (data === "\x7f") {
          if (lineBuf.length > 0) {
            lineBuf = lineBuf.slice(0, -1);
            writeEmitter.fire("\b \b");
          }
          return;
        }
        if (lineBuf.length + data.length <= MAX_TERMINAL_LINE_BUF) {
          lineBuf += data;
          writeEmitter.fire(data);
        }
      },
    };

    const term = vscode.window.createTerminal({ name: title, pty });
    term.show(true);
  });
}
