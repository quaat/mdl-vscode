import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  ExecutionMode,
  ExecutionOutcome,
  MdlRuntimeRunner,
  RunningSession,
  RuntimeConfig,
  RuntimeDiagnostic,
  buildExecutionCommand,
  buildSafeSpawnEnv,
  discoverTestsStatic,
  probeRuntime,
  runMdlTests,
} from "@mdl-tools/runtime";
import {
  ExecutionConfig,
  validateProjectConfig,
} from "@mdl-tools/workspace";

const RUNTIME_DIAG_SOURCE = "mdl-runtime";
const MAX_CONFIG_READ_BYTES = 64 * 1024;
const MAX_FIRST_LINE_BYTES = 4096;
const MAX_TERMINAL_LINE_BUF = 16 * 1024;

let activeRunner: MdlRuntimeRunner | undefined;
let runtimeDiagnostics: vscode.DiagnosticCollection | undefined;
let outputChannel: vscode.OutputChannel | undefined;
let runGeneration = 0;

export function readUserScopedRuntimeConfig(): RuntimeConfig {
  const cfg = vscode.workspace.getConfiguration("mdl");
  const racketInfo = cfg.inspect<string>("runtime.racketPath");
  const mdlRacketInfo = cfg.inspect<string>("runtime.mdlRacketPath");
  const racketPath =
    typeof racketInfo?.globalValue === "string" && racketInfo.globalValue.trim().length > 0
      ? racketInfo.globalValue.trim()
      : "racket";
  const mdlRacketPath =
    typeof mdlRacketInfo?.globalValue === "string" && mdlRacketInfo.globalValue.trim().length > 0
      ? mdlRacketInfo.globalValue.trim()
      : undefined;
  return { racketPath, mdlRacketPath };
}

export function assertTrustedLocalExecution(uri?: vscode.Uri): boolean {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showErrorMessage(
      "MDL execution and runtime probing are disabled in Restricted Mode. Trust this workspace to run MDL code."
    );
    return false;
  }
  if (uri && uri.scheme !== "file") {
    void vscode.window.showErrorMessage(
      `MDL execution requires a local filesystem file, but got '${uri.scheme}:'.`
    );
    return false;
  }
  const folders = vscode.workspace.workspaceFolders;
  if (!uri && folders && folders.length > 0 && folders.every((f) => f.uri.scheme !== "file")) {
    void vscode.window.showErrorMessage(
      "MDL execution is not supported in virtual workspaces without local filesystem roots."
    );
    return false;
  }
  return true;
}

export function detectExecutionMode(firstLine: string): ExecutionMode {
  return /^#lang\s+mdl(\s|$)/.test(firstLine.trimStart()) ? "lang-mdl" : "fload-loader";
}

function resolveContainedPath(rootDir: string, candidatePath: string): string | undefined {
  try {
    const realRoot = fs.realpathSync(rootDir);
    const realTarget = fs.realpathSync(candidatePath);
    if (realTarget === realRoot || realTarget.startsWith(realRoot + path.sep)) {
      return realTarget;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function readFirstLineBounded(filePath: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return undefined;
    const buf = Buffer.allocUnsafe(MAX_FIRST_LINE_BYTES);
    const bytesRead = fs.readSync(fd, buf, 0, MAX_FIRST_LINE_BYTES, 0);
    return buf.toString("utf8", 0, bytesRead).split(/\r?\n/, 1)[0] ?? "";
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
  }
}

function toTerminalLines(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

function applyRuntimeDiagnostics(
  collection: vscode.DiagnosticCollection,
  diags: RuntimeDiagnostic[],
  diagnosticBaseDir: string,
  fallbackUri: vscode.Uri
): void {
  const grouped = new Map<string, vscode.Diagnostic[]>();
  for (const d of diags) {
    const targetPath = d.filePath
      ? path.resolve(diagnosticBaseDir, d.filePath)
      : fallbackUri.fsPath;
    const targetUri = vscode.Uri.file(targetPath);
    const key = targetUri.toString();
    const list = grouped.get(key) ?? [];
    const line = d.hasPosition && d.line !== undefined ? Math.max(0, d.line - 1) : 0;
    const col = d.hasPosition && d.column !== undefined ? Math.max(0, d.column - 1) : 0;
    const msg = d.hasPosition ? d.message : `[runtime diagnostic without source position] ${d.message}`;
    const diag = new vscode.Diagnostic(
      new vscode.Range(line, col, line, col + 1),
      msg,
      vscode.DiagnosticSeverity.Error
    );
    diag.source = RUNTIME_DIAG_SOURCE;
    list.push(diag);
    grouped.set(key, list);
  }
  for (const [uriStr, list] of grouped.entries()) {
    collection.set(vscode.Uri.parse(uriStr), list);
  }
}

function readProjectExecutionConfig(folderPath: string): {
  ok: boolean;
  execution?: ExecutionConfig;
  entryPoints?: string[];
  error?: string;
} {
  const cfgPath = path.join(folderPath, "mdl.project.json");
  if (!fs.existsSync(cfgPath)) return { ok: true };
  if (!resolveContainedPath(folderPath, cfgPath)) {
    return { ok: false, error: `Refusing symlinked mdl.project.json escaping ${folderPath}` };
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(cfgPath, fs.constants.O_RDONLY);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      return { ok: false, error: "mdl.project.json is not a regular file." };
    }
    if (st.size > MAX_CONFIG_READ_BYTES) {
      return { ok: false, error: `mdl.project.json exceeds ${MAX_CONFIG_READ_BYTES} byte limit.` };
    }
    const rawText = fs.readFileSync(fd, "utf8");
    const raw = JSON.parse(rawText) as unknown;
    const res = validateProjectConfig(raw);
    if (!res.valid) {
      return { ok: false, error: `Invalid mdl.project.json: ${res.errors.join("; ")}` };
    }
    return {
      ok: true,
      execution: res.config.execution,
      entryPoints: res.config.entryPoints,
    };
  } catch (err) {
    return {
      ok: false,
      error: `Failed to read mdl.project.json: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
  }
}

async function ensureSavedIfDirty(doc: vscode.TextDocument): Promise<boolean> {
  if (!doc.isDirty) return true;
  const choice = await vscode.window.showWarningMessage(
    `Save '${path.basename(doc.fileName)}' before running? Unsaved edits will not be executed otherwise.`,
    { modal: true },
    "Save and Run"
  );
  if (choice !== "Save and Run") return false;
  return doc.save();
}

function runInTerminal(
  runner: MdlRuntimeRunner,
  title: string,
  entryFile: string,
  workingDirectory: string,
  mode: ExecutionMode,
  args: string[],
  env: Record<string, string> | undefined,
  diagCollection: vscode.DiagnosticCollection
): Promise<ExecutionOutcome> {
  const runtimeCfg = readUserScopedRuntimeConfig();
  const writeEmitter = new vscode.EventEmitter<string>();
  const closeEmitter = new vscode.EventEmitter<number | void>();
  const myGen = ++runGeneration;
  const diagnosticBaseDir = mode === "fload-loader" ? workingDirectory : path.dirname(entryFile);
  let session: RunningSession | undefined;
  let lineBuf = "";
  let settled = false;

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
        writeEmitter.fire(toTerminalLines(`[mdl-runtime] Starting (${mode}): ${entryFile}\n`));
        diagCollection.clear();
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
          if (myGen === runGeneration && outcome.diagnostics.length > 0) {
            applyRuntimeDiagnostics(
              diagCollection,
              outcome.diagnostics,
              diagnosticBaseDir,
              vscode.Uri.file(entryFile)
            );
          }
          writeEmitter.fire(
            toTerminalLines(
              `\n[mdl-runtime] Finished: status=${outcome.status}, exitCode=${outcome.exitCode ?? "null"} (${outcome.durationMs}ms)\n`
            )
          );
          closeEmitter.fire(outcome.exitCode ?? 1);
          resolveOnce(outcome);
        });
      },
      close: () => {
        if (session) {
          session.cancel();
        } else {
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

class MdlTaskProvider implements vscode.TaskProvider {
  provideTasks(): vscode.Task[] {
    return [];
  }

  resolveTask(task: vscode.Task): vscode.Task | undefined {
    const def = task.definition as {
      type?: string;
      file?: string;
      mode?: ExecutionMode;
      args?: string[];
      runOptions?: { runOn?: string };
    };
    const taskRunOn = (task as { runOptions?: { runOn?: string } }).runOptions?.runOn;
    if (taskRunOn === "folderOpen" || def.runOptions?.runOn === "folderOpen") {
      return undefined;
    }
    if (def.type !== "mdl" || typeof def.file !== "string") return undefined;

    const scopedFolder =
      task.scope && typeof task.scope === "object" && "uri" in task.scope
        ? (task.scope as vscode.WorkspaceFolder)
        : vscode.workspace.workspaceFolders?.[0];
    if (!scopedFolder || !assertTrustedLocalExecution(scopedFolder.uri)) return undefined;

    const absFile = resolveContainedPath(
      scopedFolder.uri.fsPath,
      path.resolve(scopedFolder.uri.fsPath, def.file)
    );
    if (!absFile) return undefined;

    const firstLine = readFirstLineBounded(absFile);
    if (firstLine === undefined) return undefined;
    const detectedMode = detectExecutionMode(firstLine);
    const mode: ExecutionMode = def.mode ?? detectedMode;
    if (mode === "lang-mdl" && detectedMode !== "lang-mdl") {
      return undefined;
    }

    const runtimeCfg = readUserScopedRuntimeConfig();
    try {
      const { command, args } = buildExecutionCommand({
        entryFile: absFile,
        workingDirectory: scopedFolder.uri.fsPath,
        mode,
        args: Array.isArray(def.args) ? def.args.filter((x): x is string => typeof x === "string") : [],
        runtime: runtimeCfg,
      });
      const env = buildSafeSpawnEnv(runtimeCfg.env) as Record<string, string>;
      return new vscode.Task(
        task.definition,
        scopedFolder,
        `Run ${def.file}`,
        "mdl",
        new vscode.ProcessExecution(command, args, {
          cwd: scopedFolder.uri.fsPath,
          env,
        })
      );
    } catch {
      return undefined;
    }
  }
}

export function registerRuntimeFeatures(context: vscode.ExtensionContext): void {
  const runner = new MdlRuntimeRunner();
  activeRunner = runner;
  const diags = vscode.languages.createDiagnosticCollection(RUNTIME_DIAG_SOURCE);
  runtimeDiagnostics = diags;
  const channel = vscode.window.createOutputChannel("MDL Runtime");
  outputChannel = channel;

  const testController = vscode.tests.createTestController("mdl-tests", "MDL Tests");

  const refreshTestsForDocument = (doc: vscode.TextDocument): void => {
    if (doc.languageId !== "mdl" || doc.uri.scheme !== "file") return;
    const fileItemId = doc.uri.toString();
    const baseName = path.basename(doc.fileName).toLowerCase();
    const text = doc.getText();
    if (!baseName.includes("test") && !text.includes("<DEFTEST") && !text.includes("TEST-")) {
      testController.items.delete(fileItemId);
      return;
    }
    const discovered = discoverTestsStatic(text, doc.fileName);
    if (discovered.length === 0 && !baseName.includes("test")) {
      testController.items.delete(fileItemId);
      return;
    }
    const fileItem = testController.createTestItem(
      fileItemId,
      path.basename(doc.fileName),
      doc.uri
    );
    for (const tc of discovered) {
      const child = testController.createTestItem(tc.id, tc.name, doc.uri);
      const line0 = Math.max(0, tc.line - 1);
      child.range = new vscode.Range(line0, 0, line0, 0);
      fileItem.children.add(child);
    }
    testController.items.add(fileItem);
  };

  testController.createRunProfile(
    "Run MDL Tests",
    vscode.TestRunProfileKind.Run,
    async (request, token) => {
      const run = testController.createTestRun(request);
      let activeSession: RunningSession | undefined;
      const cancelSub = token.onCancellationRequested(() => {
        activeSession?.cancel();
      });

      try {
        if (!assertTrustedLocalExecution()) {
          return;
        }
        const runtimeCfg = readUserScopedRuntimeConfig();
        const rawTimeout =
          vscode.workspace.getConfiguration("mdl").get<number>("runtime.testTimeoutMs") ?? 30_000;
        const timeoutMs = Math.max(1000, Math.min(600_000, Number.isFinite(rawTimeout) ? rawTimeout : 30_000));
        const excludedIds = new Set((request.exclude ?? []).map((i) => i.id));

        const items: vscode.TestItem[] = [];
        if (request.include) {
          items.push(...request.include);
        } else {
          testController.items.forEach((item) => items.push(item));
        }

        const seenFiles = new Set<string>();
        const myGen = ++runGeneration;
        diags.clear();

        for (const item of items) {
          if (token.isCancellationRequested) break;
          if (excludedIds.has(item.id)) continue;
          const target = item.parent ?? item;
          if (excludedIds.has(target.id)) continue;
          if (!target.uri || seenFiles.has(target.uri.toString())) continue;
          seenFiles.add(target.uri.toString());
          if (target.uri.scheme !== "file") continue;

          const doc = vscode.workspace.textDocuments.find(
            (d) => d.uri.toString() === target.uri?.toString()
          );
          if (doc && !(await ensureSavedIfDirty(doc))) {
            run.skipped(target);
            continue;
          }

          const firstLine = readFirstLineBounded(target.uri.fsPath);
          if (firstLine === undefined) {
            run.failed(target, new vscode.TestMessage("Unable to read test file."));
            continue;
          }
          const mode = detectExecutionMode(firstLine);
          const folder = vscode.workspace.getWorkspaceFolder(target.uri);
          const cwd = folder?.uri.fsPath ?? path.dirname(target.uri.fsPath);

          run.started(target);
          target.children.forEach((c) => {
            if (!excludedIds.has(c.id)) run.started(c);
          });

          const res = await runMdlTests(
            {
              filePath: target.uri.fsPath,
              workingDirectory: cwd,
              mode,
              runtime: runtimeCfg,
              timeoutMs,
              onSession: (s: RunningSession) => {
                activeSession = s;
                if (token.isCancellationRequested) s.cancel();
              },
            },
            runner
          );
          activeSession = undefined;

          if (res.outcome.stdout) run.appendOutput(res.outcome.stdout.replace(/\r?\n/g, "\r\n"));
          if (res.outcome.stderr) run.appendOutput(res.outcome.stderr.replace(/\r?\n/g, "\r\n"));

          if (myGen === runGeneration && res.outcome.diagnostics.length > 0) {
            const diagBase = mode === "fload-loader" ? cwd : path.dirname(target.uri.fsPath);
            applyRuntimeDiagnostics(diags, res.outcome.diagnostics, diagBase, target.uri);
          }

          if (res.cases.length > 0 && target.children.size > 0) {
            target.children.forEach((child) => {
              if (excludedIds.has(child.id)) return;
              const match = res.cases.find((c) => c.name === child.label);
              if (!match) {
                run.skipped(child);
              } else if (match.status === "passed") {
                run.passed(child);
              } else if (match.status === "skipped") {
                run.skipped(child);
              } else {
                run.failed(child, new vscode.TestMessage(match.message ?? "Test failed"));
              }
            });
          }

          if (res.outcome.status === "success") {
            run.passed(target, res.outcome.durationMs);
          } else {
            run.failed(
              target,
              new vscode.TestMessage(
                (res.outcome.errorMessage ?? res.outcome.stderr) || "Tests failed"
              ),
              res.outcome.durationMs
            );
          }
        }
      } finally {
        cancelSub.dispose();
        run.end();
      }
    },
    true
  );

  for (const doc of vscode.workspace.textDocuments) {
    refreshTestsForDocument(doc);
  }

  context.subscriptions.push(
    diags,
    channel,
    testController,
    vscode.workspace.onDidOpenTextDocument(refreshTestsForDocument),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      testController.items.delete(doc.uri.toString());
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      diags.delete(e.document.uri);
      refreshTestsForDocument(e.document);
    }),
    vscode.tasks.registerTaskProvider("mdl", new MdlTaskProvider()),

    vscode.commands.registerCommand("mdl.checkRuntime", async () => {
      if (!assertTrustedLocalExecution()) return;
      const cfg = readUserScopedRuntimeConfig();
      const res = await probeRuntime(cfg);
      channel.clear();
      channel.appendLine(`[check-runtime] ${res.message}`);
      if (res.capabilities) {
        channel.appendLine(`  racketPath: ${res.capabilities.racketPath}`);
        channel.appendLine(`  version: ${res.capabilities.racketVersion} (${res.capabilities.vmKind})`);
        if (res.capabilities.mdlRacketPath) {
          channel.appendLine(`  mdlRacketPath: ${res.capabilities.mdlRacketPath}`);
        }
        channel.appendLine(`  #lang mdl: ${res.capabilities.langMdlSupported}`);
        channel.appendLine(`  mdl/loader (FLOAD): ${res.capabilities.loaderSupported}`);
      } else if (res.stderr) {
        channel.appendLine(res.stderr);
      }
      if (res.ok) {
        void vscode.window.showInformationMessage(res.message);
      } else {
        channel.show(true);
        void vscode.window.showErrorMessage(res.message);
      }
    }),

    vscode.commands.registerCommand("mdl.runCurrentFile", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== "mdl") {
        void vscode.window.showErrorMessage("Open an MDL file to run.");
        return;
      }
      const doc = editor.document;
      if (!assertTrustedLocalExecution(doc.uri)) return;
      if (!(await ensureSavedIfDirty(doc))) return;

      const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
      let entryFile = doc.fileName;
      let cwd = path.dirname(doc.fileName);
      let args: string[] = [];
      let env: Record<string, string> | undefined;
      if (folder) {
        const containedEntry = resolveContainedPath(folder.uri.fsPath, doc.fileName);
        if (!containedEntry) {
          void vscode.window.showErrorMessage("Refusing to execute file outside workspace root.");
          return;
        }
        entryFile = containedEntry;
        cwd = folder.uri.fsPath;
        const proj = readProjectExecutionConfig(folder.uri.fsPath);
        if (!proj.ok) {
          void vscode.window.showErrorMessage(proj.error ?? "Invalid project configuration.");
          return;
        }
        if (proj.execution?.workingDirectory) {
          const containedCwd = resolveContainedPath(
            folder.uri.fsPath,
            path.resolve(folder.uri.fsPath, proj.execution.workingDirectory)
          );
          if (!containedCwd) {
            void vscode.window.showErrorMessage("execution.workingDirectory escapes workspace root.");
            return;
          }
          cwd = containedCwd;
        }
        args = proj.execution?.args ?? [];
        env = proj.execution?.env;
      }

      const mode = detectExecutionMode(doc.lineAt(0).text);
      await runInTerminal(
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

    vscode.commands.registerCommand("mdl.runProject", async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) {
        void vscode.window.showErrorMessage("Open a workspace folder to run an MDL project.");
        return;
      }
      if (!assertTrustedLocalExecution(folder.uri)) return;
      const proj = readProjectExecutionConfig(folder.uri.fsPath);
      if (!proj.ok) {
        void vscode.window.showErrorMessage(proj.error ?? "Invalid mdl.project.json.");
        return;
      }
      const relEntry = proj.execution?.entryPoint ?? proj.entryPoints?.[0];
      if (!relEntry) {
        void vscode.window.showErrorMessage(
          "No project entry point configured. Set execution.entryPoint or entryPoints[0] in mdl.project.json."
        );
        return;
      }
      const absEntry = resolveContainedPath(
        folder.uri.fsPath,
        path.resolve(folder.uri.fsPath, relEntry)
      );
      if (!absEntry) {
        void vscode.window.showErrorMessage(
          `Configured entry point does not exist or escapes workspace root: ${relEntry}`
        );
        return;
      }
      const openDoc = vscode.workspace.textDocuments.find((d) => d.fileName === absEntry);
      if (openDoc && !(await ensureSavedIfDirty(openDoc))) return;

      const cwd = proj.execution?.workingDirectory
        ? resolveContainedPath(
            folder.uri.fsPath,
            path.resolve(folder.uri.fsPath, proj.execution.workingDirectory)
          )
        : folder.uri.fsPath;
      if (!cwd) {
        void vscode.window.showErrorMessage("execution.workingDirectory escapes workspace root.");
        return;
      }
      const firstLine = readFirstLineBounded(absEntry);
      if (firstLine === undefined) {
        void vscode.window.showErrorMessage(`Unable to read entry point: ${relEntry}`);
        return;
      }
      const mode = detectExecutionMode(firstLine);

      await runInTerminal(
        runner,
        `MDL Project: ${path.basename(folder.uri.fsPath)}`,
        absEntry,
        cwd,
        mode,
        proj.execution?.args ?? [],
        proj.execution?.env,
        diags
      );
    }),

    vscode.commands.registerCommand("mdl.stopExecution", () => {
      const active = runner.getActiveSessionIds();
      if (active.length === 0) {
        void vscode.window.showInformationMessage("No MDL execution is currently running.");
        return;
      }
      runner.disposeAll();
      void vscode.window.showInformationMessage(`Stopped ${active.length} active MDL session(s).`);
    }),

    vscode.commands.registerCommand("mdl.createProject", async () => {
      if (!assertTrustedLocalExecution()) return;
      const picked = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: "Select Directory for New MDL Project",
      });
      if (!picked || picked.length === 0) return;
      if (picked[0].scheme !== "file") {
        void vscode.window.showErrorMessage("Project creation requires a local filesystem directory.");
        return;
      }
      const targetDir = fs.realpathSync(picked[0].fsPath);

      const filesToCreate: Array<[string, string]> = [
        [
          "mdl.project.json",
          JSON.stringify(
            {
              schemaVersion: 1,
              profile: "mdl-racket",
              sourceRoots: ["src"],
              entryPoints: ["src/main.mdl"],
              execution: {
                entryPoint: "src/main.mdl",
                workingDirectory: ".",
                args: [],
                testPattern: "tests/*.mdl",
              },
              format: { indentSize: 2, useTabs: false },
            },
            null,
            2
          ) + "\n",
        ],
        [
          "src/main.mdl",
          '#lang mdl\n\n<DEFINE GREET (NAME)\n  #DECL ((NAME) STRING)\n  <PRINC "Hello, ">\n  <PRINC .NAME>\n  <PRINC "!">\n  <CRLF>>\n\n<GREET "MDL-Racket">\n',
        ],
        [
          "tests/main.test.mdl",
          '#lang mdl\n\n<DEFINE TEST-ADD ()\n  <COND (<==? <+ 1 2> 3>\n         <PRINC "MDL-TEST-PASS TEST-ADD">\n         <CRLF>\n         T)\n        (T\n         <PRINC "MDL-TEST-FAIL TEST-ADD: expected 3">\n         <CRLF>\n         #FALSE ())>>\n\n<TEST-ADD>\n',
        ],
        [
          "README.md",
          "# MDL Project\n\n## Prerequisites\n\n- Racket with MDL-Racket installed (or `mdl.runtime.mdlRacketPath` configured in user settings).\n\n## Commands\n\n- Run: `racket src/main.mdl`\n- Test: `racket tests/main.test.mdl`\n- Lint: `npx @mdl-tools/lint src/main.mdl`\n- Format: `npx @mdl-tools/formatter --check src/main.mdl`\n",
        ],
      ];

      for (const [rel] of filesToCreate) {
        if (fs.existsSync(path.join(targetDir, rel))) {
          void vscode.window.showErrorMessage(
            `Refusing to overwrite existing file '${rel}' in ${targetDir}.`
          );
          return;
        }
      }
      for (const [rel, content] of filesToCreate) {
        const full = path.join(targetDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        if (!resolveContainedPath(targetDir, path.dirname(full))) {
          void vscode.window.showErrorMessage(`Refusing symlinked subdirectory for '${rel}'.`);
          return;
        }
        fs.writeFileSync(full, content, { encoding: "utf8", flag: "wx" });
      }
      void vscode.window.showInformationMessage(`Created MDL project in ${targetDir}.`);
    })
  );
}

export function disposeRuntimeFeatures(): void {
  activeRunner?.disposeAll();
  activeRunner = undefined;
  runtimeDiagnostics?.dispose();
  runtimeDiagnostics = undefined;
  outputChannel?.dispose();
  outputChannel = undefined;
}
