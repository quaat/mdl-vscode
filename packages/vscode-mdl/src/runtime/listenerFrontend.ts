import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  canonicalizeListenerRoot,
  ListenerEvalResult,
  MdlListenerCompatibilityError,
  MdlListenerManager,
  MdlListenerSession,
  RuntimeDiagnostic,
  SourceDescriptor,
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
  session: MdlListenerSession | undefined;
  detachOutput?: () => void;
  detachWaiting?: () => void;
  detachExit?: () => void;
}

let activeManager: MdlListenerManager | undefined;
const activeTerminals = new Map<string, TerminalEntry>();

function buildSourceDescriptor(
  doc: vscode.TextDocument,
  range?: vscode.Range
): SourceDescriptor {
  return {
    uri: doc.uri.toString(),
    version: doc.version,
    sourceName: doc.fileName,
    startLine: range ? range.start.line + 1 : 1,
    startColumn: range ? range.start.character + 1 : 1,
    endLine: range ? range.end.line + 1 : doc.lineCount,
    endColumn: range ? range.end.character + 1 : 1,
    saved: !doc.isDirty,
  };
}

function mapListenerErrorToDiagnostics(
  res: ListenerEvalResult,
  fallbackFile: string
): RuntimeDiagnostic[] {
  if (res.status !== "error" && res.status !== "unsupported") {
    return [];
  }
  const err = res.error;
  if (!err) return [];
  const hasPosition = typeof err.line === "number";
  const stage: RuntimeDiagnostic["stage"] =
    err.stage === "reader" ||
    err.stage === "compiler" ||
    err.stage === "loader" ||
    err.stage === "runtime"
      ? err.stage
      : "unknown";
  return [
    {
      filePath: err.file && err.file !== "<listener>" ? err.file : fallbackFile,
      line: err.line,
      column: err.column,
      hasPosition,
      stage,
      message: `${err.code}: ${err.message}`,
      raw: `${err.code}: ${err.message}`,
    },
  ];
}

function formatEvalResult(controller: ListenerTerminalController, res: ListenerEvalResult): void {
  controller.flushPendingCr();
  if (res.status === "ok") {
    if (res.results.length === 0) {
      controller.writeLine("; (no values)");
    } else {
      for (const entry of res.results) {
        const truncNote = entry.truncated ? " [truncated]" : "";
        controller.writeLine(`=> ${entry.value}  ; ${entry.type}${truncNote}`);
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

function detachSessionSubscriptions(entry: TerminalEntry): void {
  entry.detachOutput?.();
  entry.detachWaiting?.();
  entry.detachExit?.();
  entry.detachOutput = undefined;
  entry.detachWaiting = undefined;
  entry.detachExit = undefined;
}

function bindSessionToTerminalEntry(
  entry: TerminalEntry,
  session: MdlListenerSession
): void {
  detachSessionSubscriptions(entry);
  entry.session = session;
  entry.detachOutput = session.onOutput((ev) => {
    if (entry.session !== session) return;
    entry.controller.writeOutput(ev.text);
  });
  entry.detachWaiting = session.onWaitingForInput(() => {
    if (entry.session !== session) return;
    entry.controller.writeLine("; [waiting for program input]");
  });
  entry.detachExit = session.onExit((info) => {
    if (entry.session !== session) return;
    entry.controller.writeLine(
      `\n--- Listener exited (code=${String(info.code)}, signal=${String(info.signal)}) ---`
    );
  });
}

function attachTerminalToSession(
  rootDir: string,
  session: MdlListenerSession,
  channel: vscode.OutputChannel
): TerminalEntry {
  const existing = activeTerminals.get(rootDir);
  if (existing) {
    bindSessionToTerminalEntry(existing, session);
    return existing;
  }

  const writeEmitter = new vscode.EventEmitter<string>();
  const closeEmitter = new vscode.EventEmitter<number | void>();

  // Mutable holder so callbacks always resolve the current session, never a stale closure.
  const entryRef: { current: TerminalEntry | undefined } = { current: undefined };

  const controller = new ListenerTerminalController({
    onWrite: (data) => writeEmitter.fire(data),
    onClose: (code) => closeEmitter.fire(code),
    onEvaluate: async (source) => {
      if (!assertTrustedLocalExecution()) return;
      const curSession = entryRef.current?.session;
      if (!curSession || curSession.getState() === "stopped" || curSession.getState() === "failed") {
        controller.writeLine(
          "[listener] No active session. Run 'MDL: Start Listener' or 'MDL: Reset Listener'."
        );
        controller.writePrompt();
        return;
      }
      try {
        const res = await curSession.evaluate(source, "<listener>");
        formatEvalResult(controller, res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.writeLine(`[listener-error] ${msg}`);
        controller.writePrompt();
        channel.appendLine(`[listener] ${msg}`);
      }
    },
    onSendInput: async (data, eof) => {
      if (!assertTrustedLocalExecution()) return;
      const curSession = entryRef.current?.session;
      if (!curSession || curSession.getState() === "stopped" || curSession.getState() === "failed") {
        controller.writeLine("[listener] No active session to receive input.");
        return;
      }
      try {
        await curSession.sendInput(data, eof);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.writeLine(`[input-error] ${msg}`);
      }
    },
    onInterrupt: async () => {
      if (!assertTrustedLocalExecution()) return;
      const curSession = entryRef.current?.session;
      if (!curSession) return;
      try {
        await curSession.interrupt();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.writeLine(`[interrupt-error] ${msg}`);
      }
    },
    getState: () => entryRef.current?.session?.getState() ?? "stopped",
  });

  const pty: vscode.Pseudoterminal = {
    onDidWrite: writeEmitter.event,
    onDidClose: closeEmitter.event,
    open: () => controller.open(),
    close: () => {
      controller.handleUserClose();
      if (entryRef.current) {
        detachSessionSubscriptions(entryRef.current);
      }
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
    session,
  };
  entryRef.current = entry;
  bindSessionToTerminalEntry(entry, session);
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
  diags: RuntimeDiagnosticManager,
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
          detachSessionSubscriptions(term);
          term.session = undefined;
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
        const descriptor = buildSourceDescriptor(doc, editor.selection);
        const rootDir = await resolveListenerRoot(doc.uri);
        const ctx = await ensureSessionAndTerminal(manager, rootDir, channel, true);
        if (!ctx) return undefined;

        const gen = diags.nextGeneration();
        ctx.entry.controller.writeLine(`\n; Evaluating selection from ${path.basename(doc.fileName)}`);
        const res = await ctx.session.evaluate(source, descriptor);
        diags.publishIfCurrent(
          gen,
          mapListenerErrorToDiagnostics(res, doc.fileName),
          rootDir,
          doc.uri
        );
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

        const formRange = new vscode.Range(
          doc.positionAt(extracted.startOffset),
          doc.positionAt(extracted.endOffset)
        );
        const descriptor = buildSourceDescriptor(doc, formRange);
        const rootDir = await resolveListenerRoot(doc.uri);
        const ctx = await ensureSessionAndTerminal(manager, rootDir, channel, true);
        if (!ctx) return undefined;

        const gen = diags.nextGeneration();
        ctx.entry.controller.writeLine(`\n; Evaluating form from ${path.basename(doc.fileName)}`);
        const res = await ctx.session.evaluate(extracted.source, descriptor);
        diags.publishIfCurrent(
          gen,
          mapListenerErrorToDiagnostics(res, doc.fileName),
          rootDir,
          doc.uri
        );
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

        const gen = diags.nextGeneration();
        ctx.entry.controller.writeLine(`\n; Loading ${relPath}`);
        const res = await ctx.session.load(relPath);
        diags.publishIfCurrent(
          gen,
          mapListenerErrorToDiagnostics(res, doc.fileName),
          rootDir,
          doc.uri
        );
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
      const prevEntry = activeTerminals.get(rootDir);
      if (prevEntry) {
        prevEntry.controller.writeLine(
          "\n--- Resetting listener session (previous globals and definitions cleared) ---"
        );
      }
      try {
        const session = await manager.reset(rootDir, cfg);
        const entry = attachTerminalToSession(rootDir, session, channel);
        entry.controller.writeLine("--- Listener session reset ---");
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
        detachSessionSubscriptions(entry);
        entry.session = undefined;
        entry.controller.writeLine("\n--- Listener session stopped ---");
      }
      return { stopped: true, rootDir };
    })
  );

  if (context.extensionMode === vscode.ExtensionMode.Test) {
    context.subscriptions.push(
      vscode.commands.registerCommand(
        "mdl._testSendListenerInput",
        async (data: string) => {
          const editor = vscode.window.activeTextEditor;
          const rootDir = await resolveListenerRoot(editor?.document.uri);
          const entry = activeTerminals.get(rootDir);
          if (!entry) return { sent: false };
          entry.controller.handleInput(data);
          await new Promise((r) => setTimeout(r, 250));
          return {
            sent: true,
            transcript: entry.controller.getTranscriptPreview(),
          };
        }
      )
    );
  }
}

export async function disposeListenerFeatures(): Promise<void> {
  await activeManager?.disposeAll();
  activeManager = undefined;
  for (const entry of activeTerminals.values()) {
    detachSessionSubscriptions(entry);
    entry.session = undefined;
  }
  activeTerminals.clear();
}
