import * as path from "node:path";
import * as vscode from "vscode";
import {
  ExecutionOutcome,
  MdlRuntimeRunner,
  ProbeResult,
  probeRuntime,
} from "@mdl-tools/runtime";
import {
  assertTrustedLocalExecution,
  detectExecutionMode,
  ensureSavedIfDirty,
  loadProjectExecutionConfig,
  readFirstLineWithinRoot,
  readUserScopedRuntimeConfig,
  resolveTargetWorkspaceFolder,
  validateExecutionDirectory,
} from "./config";
import { RuntimeDiagnosticManager } from "./diagnostics";
import { registerDebugFeatures } from "./debug";
import { disposeListenerFeatures, registerListenerFeatures } from "./listenerFrontend";
import { registerCreateProjectCommand } from "./scaffold";
import { runInTerminal } from "./terminal";
import { registerMdlTestController } from "./testing";

let activeRunner: MdlRuntimeRunner | undefined;
let diagManager: RuntimeDiagnosticManager | undefined;
let outputChannel: vscode.OutputChannel | undefined;

export function registerRuntimeFeatures(context: vscode.ExtensionContext): void {
  const runner = new MdlRuntimeRunner();
  activeRunner = runner;
  const diags = new RuntimeDiagnosticManager();
  diagManager = diags;
  const channel = vscode.window.createOutputChannel("MDL Runtime");
  outputChannel = channel;

  registerMdlTestController(context, runner, diags, channel);
  registerCreateProjectCommand(context);
  registerListenerFeatures(context, diags, channel);
  registerDebugFeatures(context);

  context.subscriptions.push(
    diags,
    channel,

    vscode.commands.registerCommand("mdl.checkRuntime", async (): Promise<ProbeResult | undefined> => {
      if (!assertTrustedLocalExecution()) return undefined;
      const cfg = readUserScopedRuntimeConfig();
      const res = await probeRuntime(cfg);
      channel.clear();
      channel.appendLine(`[check-runtime] ${res.message}`);
      if (res.capabilities) {
        const caps = res.capabilities;
        channel.appendLine(`  racketPath: ${caps.racketPath}`);
        channel.appendLine(`  version: ${caps.racketVersion} (${caps.vmKind})`);
        if (caps.mdlRacketPath) {
          channel.appendLine(`  mdlRacketPath (configured): ${caps.mdlRacketPath}`);
        }
        if (caps.resolvedCollectionDir) {
          channel.appendLine(`  resolvedCollectionDir: ${caps.resolvedCollectionDir}`);
        }
        if (caps.packageVersion) {
          channel.appendLine(`  packageVersion (runtime-reported): ${caps.packageVersion}`);
        } else {
          channel.appendLine("  packageVersion (runtime-reported): unknown");
        }
        if (caps.resolvedModules) {
          for (const [k, v] of Object.entries(caps.resolvedModules)) {
            if (v) channel.appendLine(`  module[${k}]: ${v}`);
          }
        }
        channel.appendLine(`  #lang mdl: ${caps.langMdlSupported}`);
        channel.appendLine(`  mdl/loader (FLOAD): ${caps.loaderSupported}`);
        channel.appendLine(
          `  listener (persistent): ${caps.listenerSupported ?? false} (protocols: ${caps.listenerProtocolVersions?.join(", ") || "none"})`
        );
        channel.appendLine(
          `  debugger (native): ${caps.debugSupported ?? false} (protocols: ${caps.debugProtocolVersions?.join(", ") || "none"})`
        );
        if (caps.compatibilityStatus) {
          channel.appendLine(`  compatibilityStatus: ${caps.compatibilityStatus}`);
        }
        for (const w of caps.warnings ?? []) {
          channel.appendLine(`  WARNING: ${w}`);
        }
      } else if (res.stderr) {
        channel.appendLine(res.stderr);
      }
      if (res.ok) {
        if (res.capabilities?.warnings && res.capabilities.warnings.length > 0) {
          channel.show(true);
          void vscode.window.showWarningMessage(
            `${res.message} (${res.capabilities.warnings.length} compatibility warning(s); see MDL Runtime output).`
          );
        } else {
          void vscode.window.showInformationMessage(res.message);
        }
      } else {
        channel.show(true);
        void vscode.window.showErrorMessage(res.message);
      }
      return res;
    }),

    vscode.commands.registerCommand("mdl.runCurrentFile", async (): Promise<ExecutionOutcome | undefined> => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== "mdl") {
        void vscode.window.showErrorMessage("Open an MDL file to run.");
        return undefined;
      }
      const doc = editor.document;
      if (!assertTrustedLocalExecution(doc.uri)) return undefined;
      if (!(await ensureSavedIfDirty(doc))) return undefined;

      const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
      let entryFile = doc.fileName;
      let firstLine = "";
      let cwd = path.dirname(doc.fileName);
      let args: string[] = [];
      let env: Record<string, string> | undefined;

      if (folder) {
        const proj = loadProjectExecutionConfig(folder.uri.fsPath);
        if (!proj.ok || !proj.canonicalRoot) {
          void vscode.window.showErrorMessage(proj.error ?? "Invalid project configuration.");
          return undefined;
        }
        const entryCheck = readFirstLineWithinRoot(proj.canonicalRoot, doc.fileName);
        if (!entryCheck.ok) {
          void vscode.window.showErrorMessage(`Refusing to execute file: ${entryCheck.error}`);
          return undefined;
        }
        entryFile = entryCheck.canonicalPath;
        firstLine = entryCheck.firstLine;
        cwd = proj.canonicalRoot;
        if (proj.execution?.workingDirectory) {
          const cwdCheck = validateExecutionDirectory(
            proj.canonicalRoot,
            path.resolve(proj.canonicalRoot, proj.execution.workingDirectory)
          );
          if (!cwdCheck.ok) {
            void vscode.window.showErrorMessage(cwdCheck.error);
            return undefined;
          }
          cwd = cwdCheck.canonicalDir;
        }
        args = proj.execution?.args ?? [];
        env = proj.execution?.env;
      } else {
        const singleCheck = readFirstLineWithinRoot(path.dirname(doc.fileName), doc.fileName);
        if (!singleCheck.ok) {
          void vscode.window.showErrorMessage(`Refusing to execute file: ${singleCheck.error}`);
          return undefined;
        }
        entryFile = singleCheck.canonicalPath;
        firstLine = singleCheck.firstLine;
      }

      const mode = detectExecutionMode(firstLine);
      return runInTerminal(
        runner,
        `MDL: ${path.basename(entryFile)}`,
        entryFile,
        cwd,
        mode,
        args,
        env,
        diags
      );
    }),

    vscode.commands.registerCommand("mdl.runProject", async (): Promise<ExecutionOutcome | undefined> => {
      const folder = await resolveTargetWorkspaceFolder();
      if (!folder) {
        void vscode.window.showErrorMessage("Open a workspace folder to run an MDL project.");
        return undefined;
      }
      if (!assertTrustedLocalExecution(folder.uri)) return undefined;
      const proj = loadProjectExecutionConfig(folder.uri.fsPath);
      if (!proj.ok || !proj.canonicalRoot) {
        void vscode.window.showErrorMessage(proj.error ?? "Invalid mdl.project.json.");
        return undefined;
      }
      const relEntry = proj.execution?.entryPoint ?? proj.entryPoints?.[0];
      if (!relEntry) {
        void vscode.window.showErrorMessage(
          "No project entry point configured. Set execution.entryPoint or entryPoints[0] in mdl.project.json."
        );
        return undefined;
      }
      const preCheck = readFirstLineWithinRoot(
        proj.canonicalRoot,
        path.resolve(proj.canonicalRoot, relEntry)
      );
      if (!preCheck.ok) {
        void vscode.window.showErrorMessage(`Invalid project entry point '${relEntry}': ${preCheck.error}`);
        return undefined;
      }
      const absEntry = preCheck.canonicalPath;
      const openDoc = vscode.workspace.textDocuments.find((d) => d.fileName === absEntry);
      if (openDoc && !(await ensureSavedIfDirty(openDoc))) return undefined;

      // Re-read after any dirty-document save so execution mode reflects the saved source
      const entryCheck = openDoc ? readFirstLineWithinRoot(proj.canonicalRoot, absEntry) : preCheck;
      if (!entryCheck.ok) {
        void vscode.window.showErrorMessage(`Invalid project entry point '${relEntry}': ${entryCheck.error}`);
        return undefined;
      }

      let cwd = proj.canonicalRoot;
      if (proj.execution?.workingDirectory) {
        const cwdCheck = validateExecutionDirectory(
          proj.canonicalRoot,
          path.resolve(proj.canonicalRoot, proj.execution.workingDirectory)
        );
        if (!cwdCheck.ok) {
          void vscode.window.showErrorMessage(cwdCheck.error);
          return undefined;
        }
        cwd = cwdCheck.canonicalDir;
      }
      const mode = detectExecutionMode(entryCheck.firstLine);

      return runInTerminal(
        runner,
        `MDL Project: ${path.basename(proj.canonicalRoot)}`,
        absEntry,
        cwd,
        mode,
        proj.execution?.args ?? [],
        proj.execution?.env,
        diags
      );
    }),

    vscode.commands.registerCommand("mdl.stopExecution", async () => {
      const active = runner.getActiveSessionIds();
      if (active.length === 0) {
        void vscode.window.showInformationMessage("No MDL execution is currently running.");
        return;
      }
      const disposeRes = await runner.disposeAll(5000);
      if (disposeRes.terminationErrors.length > 0) {
        void vscode.window.showErrorMessage(
          `Error terminating MDL session(s): ${disposeRes.terminationErrors.join("; ")}`
        );
      } else if (disposeRes.remainingSessionIds.length === 0) {
        void vscode.window.showInformationMessage(
          `Stopped ${disposeRes.disposedCount} active MDL session(s).`
        );
      } else {
        void vscode.window.showWarningMessage(
          `Requested stop for ${active.length} session(s), but ${disposeRes.remainingSessionIds.length} did not exit within grace timeout.`
        );
      }
    })
  );
}

export async function disposeRuntimeFeatures(): Promise<void> {
  await disposeListenerFeatures();
  await activeRunner?.disposeAll(5000);
  activeRunner = undefined;
  diagManager?.dispose();
  diagManager = undefined;
  outputChannel?.dispose();
  outputChannel = undefined;
}
