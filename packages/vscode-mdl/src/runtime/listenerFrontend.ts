import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  canonicalizeListenerRoot,
  ListenerEvalResult,
  MdlListenerCompatibilityError,
  MdlListenerManager,
  MdlListenerSession,
} from "@mdl-tools/runtime";
import {
  assertTrustedLocalExecution,
  ensureSavedIfDirty,
  readFirstLineWithinRoot,
  readUserScopedRuntimeConfig,
  resolveTargetWorkspaceFolder,
} from "./config";
import { RuntimeDiagnosticManager } from "./diagnostics";
import { extractCurrentForm } from "./formExtractor";
import { ListenerTerminalController } from "./listenerTerminal";

interface TerminalEntry {
  terminal: vscode.Terminal;
  controller: ListenerTerminalController;
  detachOutput?: () => void;
  detachExit?: () => void;
}

let activeManager: MdlListenerManager | undefined;
const activeTerminals = new Map<string, TerminalEntry>();

function formatEvalResult(controller: ListenerTerminalController, res: ListenerEvalResult): void {
  controller.flushPendingCr();
  if (res.status === "ok") {
    if (res.results.length === 0) {
      controller.writeLine("; (no values)");
    } else {
      for (const entry of res.results) {
        controller.writeLine(`=> ${entry.value}  ; ${entry.type}`);
      }
    }
    if (typeof res.completedExpressions === "number") {
      controller.writeLine(`; loaded ${res.completedExpressions} expression(s)`);
    }
  } else {
    const err = res.error;
    const loc =
      err?.file && err?.line
        ? `${err.file}:${err.line}${err.column ? `:${err.column}` : ""} `
        : "";
    const code = err?.code ? `${err.code}: ` : "";
    const msg = err?.message ?? res.status;
    controller.writeLine(`[${err?.stage ?? res.status}] ${loc}${code}${msg}`);
  }
  controller.writePrompt();
}

async function resolveListenerRoot(docUri?: vscode.Uri): Promise<string> {
  if (docUri) {
    const folder = vscode.workspace.getWorkspaceFolder(docUri);
    if (folder) {
      return canonicalizeListenerRoot(folder.uri.fsPath);
    }
    if (docUri.scheme === "file") {
      return canonicalizeListenerRoot(path.dirname(docUri.fsPath));
    }
  }
  const targetFolder = await resolveTargetWorkspaceFolder();
  if (targetFolder) {
    return canonicalizeListenerRoot(targetFolder.uri.fsPath);
  }
  return canonicalizeListenerRoot(os.tmpdir());
}

function attachTerminalToSession(
  rootDir: string,
  session: MdlListenerSession,
  channel: vscode.OutputChannel
): TerminalEntry {
  const existing = activeTerminals.get(rootDir);
  if (existing) {
    existing.detachOutput?.();
    existing.detachExit?.();
    existing.detachOutput = session.onOutput((ev) => {
      existing.controller.writeOutput(ev.text);
    });
    existing.detachExit = session.onExit((info) => {
      existing.controller.writeLine(
        `\n--- Listener exited (code=${String(info.code)}, signal=${String(info.signal)}) ---`
      );
    });
    return existing;
  }

  const writeEmitter = new vscode.EventEmitter<string>();
  const closeEmitter = new vscode.EventEmitter<number | void>();

  const controller = new ListenerTerminalController({
    onWrite: (data) => writeEmitter.fire(data),
    onClose: (code) => closeEmitter.fire(code),
    onEvaluate: async (source) => {
      try {
        const res = await session.evaluate(source, "<listener>");
        formatEvalResult(controller, res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.writeLine(`[listener-error] ${msg}`);
        controller.writePrompt();
        channel.appendLine(`[listener] ${msg}`);
      }
    },
    onSendInput: async (data, eof) => {
      try {
        await session.sendInput(data, eof);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.writeLine(`[input-error] ${msg}`);
      }
    },
    onInterrupt: async () => {
      try {
        await session.interrupt();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.writeLine(`[interrupt-error] ${msg}`);
      }
    },
    getState: () => session.getState(),
  });

  const pty: vscode.Pseudoterminal = {
    onDidWrite: writeEmitter.event,
    onDidClose: closeEmitter.event,
    open: () => controller.open(),
    close: () => {
      controller.handleUserClose();
      entry.detachOutput?.();
      entry.detachExit?.();
      activeTerminals.delete(rootDir);
      writeEmitter.dispose();
      closeEmitter.dispose();
    },
    handleInput: (data: string) => controller.handleInput(data),
  };

  const label = path.basename(rootDir) || "MDL";
  const terminal = vscode.window.createTerminal({
    name: `MDL Listener (${label})`,
    pty,
  });

  const entry: TerminalEntry = {
    terminal,
    controller,
    detachOutput: session.onOutput((ev) => controller.writeOutput(ev.text)),
    detachExit: session.onExit((info) => {
      controller.writeLine(
        `\n--- Listener exited (code=${String(info.code)}, signal=${String(info.signal)}) ---`
      );
    }),
  };

  activeTerminals.set(rootDir, entry);
  return entry;
}

async function ensureSessionAndTerminal(
  manager: MdlListenerManager,
  rootDir: string,
  channel: vscode.OutputChannel,
  showTerminal = true
): Promise<{ session: MdlListenerSession; entry: TerminalEntry } | undefined> {
  const cfg = readUserScopedRuntimeConfig();
  try {
    const session = await manager.getOrStart(rootDir, cfg);
    const entry = attachTerminalToSession(rootDir, session, channel);
    if (showTerminal) {
      entry.terminal.show(true);
    }
    return { session, entry };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    channel.appendLine(`[listener] Failed to start listener for '${rootDir}': ${msg}`);
    if (err instanceof MdlListenerCompatibilityError) {
      void vscode.window.showErrorMessage(msg);
    } else {
      void vscode.window.showErrorMessage(`Failed to start MDL Listener: ${msg}`);
    }
    return undefined;
  }
}

export function registerListenerFeatures(
  context: vscode.ExtensionContext,
  _diags: RuntimeDiagnosticManager,
  channel: vscode.OutputChannel
): void {
  const manager = new MdlListenerManager();
  activeManager = manager;

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders((ev) => {
      for (const removed of ev.removed) {
        const root = canonicalizeListenerRoot(removed.uri.fsPath);
        void manager.stop(root);
        const term = activeTerminals.get(root);
        if (term) {
          term.detachOutput?.();
          term.detachExit?.();
        }
      }
    }),

    vscode.commands.registerCommand("mdl.startListener", async () => {
      const editor = vscode.window.activeTextEditor;
      const docUri = editor?.document.uri;
      if (!assertTrustedLocalExecution(docUri)) return undefined;
      const rootDir = await resolveListenerRoot(docUri);
      const started = await ensureSessionAndTerminal(manager, rootDir, channel, true);
      if (!started) return undefined;
      return { started: true, rootDir };
    }),

    vscode.commands.registerCommand("mdl.showListener", async () => {
      const editor = vscode.window.activeTextEditor;
      const docUri = editor?.document.uri;
      const rootDir = await resolveListenerRoot(docUri);
      const existingTerminal = activeTerminals.get(rootDir);
      if (existingTerminal) {
        existingTerminal.terminal.show(true);
        return { shown: true, rootDir };
      }
      const existingSession = manager.get(rootDir);
      if (existingSession) {
        const entry = attachTerminalToSession(rootDir, existingSession, channel);
        entry.terminal.show(true);
        return { shown: true, rootDir };
      }
      if (!assertTrustedLocalExecution(docUri)) return undefined;
      const started = await ensureSessionAndTerminal(manager, rootDir, channel, true);
      return started ? { shown: true, rootDir } : undefined;
    }),

    vscode.commands.registerCommand(
      "mdl.evaluateSelection",
      async (): Promise<ListenerEvalResult | undefined> => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== "mdl") {
          void vscode.window.showErrorMessage("Open an MDL file to evaluate.");
          return undefined;
        }
        const doc = editor.document;
        if (!assertTrustedLocalExecution(doc.uri)) return undefined;
        if (editor.selection.isEmpty) {
          void vscode.window.showErrorMessage(
            "Select an MDL expression to evaluate, or use MDL: Evaluate Current Form."
          );
          return undefined;
        }
        const source = doc.getText(editor.selection);
        const rootDir = await resolveListenerRoot(doc.uri);
        const ctx = await ensureSessionAndTerminal(manager, rootDir, channel, true);
        if (!ctx) return undefined;

        ctx.entry.controller.writeLine(`\n; Evaluating selection from ${path.basename(doc.fileName)}`);
        const res = await ctx.session.evaluate(source, doc.fileName);
        formatEvalResult(ctx.entry.controller, res);
        return res;
      }
    ),

    vscode.commands.registerCommand(
      "mdl.evaluateCurrentForm",
      async (): Promise<ListenerEvalResult | undefined> => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== "mdl") {
          void vscode.window.showErrorMessage("Open an MDL file to evaluate.");
          return undefined;
        }
        const doc = editor.document;
        if (!assertTrustedLocalExecution(doc.uri)) return undefined;

        const offset = doc.offsetAt(editor.selection.active);
        const extracted = extractCurrentForm(doc.getText(), offset);
        if (!extracted.ok) {
          void vscode.window.showErrorMessage(extracted.reason);
          return undefined;
        }

        const rootDir = await resolveListenerRoot(doc.uri);
        const ctx = await ensureSessionAndTerminal(manager, rootDir, channel, true);
        if (!ctx) return undefined;

        ctx.entry.controller.writeLine(`\n; Evaluating form from ${path.basename(doc.fileName)}`);
        const res = await ctx.session.evaluate(extracted.source, doc.fileName);
        formatEvalResult(ctx.entry.controller, res);
        return res;
      }
    ),

    vscode.commands.registerCommand(
      "mdl.loadFileIntoListener",
      async (): Promise<ListenerEvalResult | undefined> => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== "mdl") {
          void vscode.window.showErrorMessage("Open an MDL file to load into the listener.");
          return undefined;
        }
        const doc = editor.document;
        if (!assertTrustedLocalExecution(doc.uri)) return undefined;
        if (!(await ensureSavedIfDirty(doc))) return undefined;

        const rootDir = await resolveListenerRoot(doc.uri);
        const check = readFirstLineWithinRoot(rootDir, doc.fileName);
        if (!check.ok) {
          void vscode.window.showErrorMessage(`Refusing to load file: ${check.error}`);
          return undefined;
        }
        const relPath = path.relative(rootDir, check.canonicalPath);
        const ctx = await ensureSessionAndTerminal(manager, rootDir, channel, true);
        if (!ctx) return undefined;

        ctx.entry.controller.writeLine(`\n; Loading ${relPath}`);
        const res = await ctx.session.load(relPath);
        formatEvalResult(ctx.entry.controller, res);
        if (res.status === "unsupported" && res.error) {
          void vscode.window.showWarningMessage(res.error.message);
        }
        return res;
      }
    ),

    vscode.commands.registerCommand("mdl.interruptEvaluation", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!assertTrustedLocalExecution(editor?.document.uri)) return undefined;
      const rootDir = await resolveListenerRoot(editor?.document.uri);
      const session = manager.get(rootDir);
      if (!session) {
        void vscode.window.showInformationMessage("No active MDL Listener session.");
        return { interrupted: false };
      }
      const res = await session.interrupt();
      const entry = activeTerminals.get(rootDir);
      if (res.interrupted && entry) {
        entry.controller.writeLine("\n; Interrupt requested");
      }
      return res;
    }),

    vscode.commands.registerCommand("mdl.resetListener", async () => {
      const editor = vscode.window.activeTextEditor;
      const docUri = editor?.document.uri;
      if (!assertTrustedLocalExecution(docUri)) return undefined;
      const rootDir = await resolveListenerRoot(docUri);
      const cfg = readUserScopedRuntimeConfig();
      try {
        const session = await manager.reset(rootDir, cfg);
        const entry = attachTerminalToSession(rootDir, session, channel);
        entry.controller.writeLine("\n--- Listener session reset ---");
        entry.controller.writePrompt();
        entry.terminal.show(true);
        return { reset: true, rootDir };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`Failed to reset MDL Listener: ${msg}`);
        return undefined;
      }
    }),

    vscode.commands.registerCommand("mdl.stopListener", async () => {
      const editor = vscode.window.activeTextEditor;
      const rootDir = await resolveListenerRoot(editor?.document.uri);
      const session = manager.get(rootDir);
      if (!session) {
        void vscode.window.showInformationMessage("No active MDL Listener session.");
        return { stopped: false };
      }
      await manager.stop(rootDir);
      const entry = activeTerminals.get(rootDir);
      if (entry) {
        entry.controller.writeLine("\n--- Listener session stopped ---");
      }
      return { stopped: true, rootDir };
    })
  );
}

export async function disposeListenerFeatures(): Promise<void> {
  await activeManager?.disposeAll();
  activeManager = undefined;
  for (const entry of activeTerminals.values()) {
    entry.detachOutput?.();
    entry.detachExit?.();
  }
  activeTerminals.clear();
}
