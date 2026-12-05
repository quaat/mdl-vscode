import * as vscode from "vscode";
import { ExecutionMode, ExecutionOutcome, MdlRuntimeRunner } from "@mdl-tools/runtime";
import { assertTrustedLocalExecution, readUserScopedRuntimeConfig } from "./config";
import { RuntimeDiagnosticManager } from "./diagnostics";
import { createExecutionPty } from "./terminalPty";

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
  const handle = createExecutionPty(
    runner,
    entryFile,
    workingDirectory,
    mode,
    args,
    env,
    diagManager,
    {
      isTrusted: () => assertTrustedLocalExecution(vscode.Uri.file(entryFile)),
      readRuntimeConfig: readUserScopedRuntimeConfig,
      createFileUri: (p: string) => vscode.Uri.file(p),
      createWriteEmitter: () => new vscode.EventEmitter<string>(),
      createCloseEmitter: () => new vscode.EventEmitter<number | void>(),
    }
  );
  const term = vscode.window.createTerminal({ name: title, pty: handle.pty });
  term.show(true);
  return handle.outcome;
}
