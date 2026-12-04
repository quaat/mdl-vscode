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

let activeRunner: MdlRuntimeRunner | undefined;
let runtimeDiagnostics: vscode.DiagnosticCollection | undefined;
let outputChannel: vscode.OutputChannel | undefined;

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
  const hasRemoteOrVirtual =
    vscode.workspace.workspaceFolders?.some((f) => f.uri.scheme !== "file") ?? false;
  if (!uri && hasRemoteOrVirtual && vscode.workspace.workspaceFolders?.every((f) => f.uri.scheme !== "file")) {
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

function toTerminalLines(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

function applyRuntimeDiagnostics(
  collection: vscode.DiagnosticCollection,
  diags: RuntimeDiagnostic[],
  fallbackUri: vscode.Uri
): void {
  const grouped = new Map<string, vscode.Diagnostic[]>();
  for (const d of diags) {
    const targetUri = d.filePath
      ? vscode.Uri.file(path.resolve(path.dirname(fallbackUri.fsPath), d.filePath))
      : fallbackUri;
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
  try {
    const realRoot = fs.realpathSync(folderPath);
    const realCfg = fs.realpathSync(cfgPath);
    if (!realCfg.startsWith(realRoot + path.sep) && realCfg !== realRoot) {
      return { ok: false, error: `Refusing symlinked mdl.project.json escaping ${folderPath}` };
    }
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as unknown;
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
  let session: RunningSession | undefined;
  let lineBuf = "";

  const pty: vscode.Pseudoterminal = {
    onDidWrite: writeEmitter.event,
    onDidClose: closeEmitter.event,
    open: () => {
      writeEmitter.fire(toTerminalLines(`[mdl-runtime] Starting (${mode}): ${entryFile}\n`));
      diagCollection.clear();
      session = runner.start({
        entryFile,
        workingDirectory,
        mode,
        args,
        env,
        runtime: runtimeCfg,
        onStdout: (chunk) => writeEmitter.fire(toTerminalLines(chunk)),
        onStderr: (chunk) => writeEmitter.fire(toTerminalLines(chunk)),
      });
      void session.done.then((outcome) => {
        if (outcome.diagnostics.length > 0) {
          applyRuntimeDiagnostics(diagCollection, outcome.diagnostics, vscode.Uri.file(entryFile));
        }
        writeEmitter.fire(
          toTerminalLines(
            `\n[mdl-runtime] Finished: status=${outcome.status}, exitCode=${outcome.exitCode ?? "null"} (${outcome.durationMs}ms)\n`
          )
        );
        closeEmitter.fire(outcome.exitCode ?? 1);
      });
    },
    close: () => {
      session?.cancel();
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
      lineBuf += data;
      writeEmitter.fire(data);
    },
  };

  const term = vscode.window.createTerminal({ name: title, pty });
  term.show(true);

  return new Promise((resolve) => {
    const poll = setInterval(() => {
      if (session) {
        clearInterval(poll);
        void session.done.then(resolve);
      }
    }, 10);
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
    };
    if (def.type !== "mdl" || typeof def.file !== "string") return undefined;
    if (!assertTrustedLocalExecution()) return undefined;
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder || folder.uri.scheme !== "file") return undefined;

    const absFile = path.resolve(folder.uri.fsPath, def.file);
    if (!absFile.startsWith(folder.uri.fsPath + path.sep) && absFile !== folder.uri.fsPath) {
      return undefined;
    }
    const mode: ExecutionMode = def.mode ?? "lang-mdl";
    const runtimeCfg = readUserScopedRuntimeConfig();
    const { command, args } = buildExecutionCommand({
      entryFile: absFile,
      workingDirectory: folder.uri.fsPath,
      mode,
      args: Array.isArray(def.args) ? def.args.filter((x): x is string => typeof x === "string") : [],
      runtime: runtimeCfg,
    });
    const env = buildSafeSpawnEnv(runtimeCfg.env) as Record<string, string>;
    return new vscode.Task(
      task.definition,
      folder,
      `Run ${def.file}`,
      "mdl",
      new vscode.ProcessExecution(command, args, {
        cwd: folder.uri.fsPath,
        env,
      })
    );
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
    const baseName = path.basename(doc.fileName).toLowerCase();
    if (!baseName.includes("test") && !doc.getText().includes("<DEFTEST")) return;
    const discovered = discoverTestsStatic(doc.getText(), doc.fileName);
    const fileItemId = doc.uri.toString();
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
      if (!assertTrustedLocalExecution()) {
        run.end();
        return;
      }
      const runtimeCfg = readUserScopedRuntimeConfig();
      const timeoutMs =
        vscode.workspace.getConfiguration("mdl").get<number>("runtime.testTimeoutMs") ?? 30_000;

      const items: vscode.TestItem[] = [];
      if (request.include) {
        items.push(...request.include);
      } else {
        testController.items.forEach((item) => items.push(item));
      }

      const seenFiles = new Set<string>();
      for (const item of items) {
        if (token.isCancellationRequested) break;
        const target = item.parent ?? item;
        if (!target.uri || seenFiles.has(target.uri.toString())) continue;
        seenFiles.add(target.uri.toString());
        if (target.uri.scheme !== "file") continue;

        const doc = vscode.workspace.textDocuments.find(
          (d) => d.uri.toString() === target.uri?.toString()
        );
        const firstLine = doc
          ? doc.lineAt(0).text
          : fs.readFileSync(target.uri.fsPath, "utf8").split(/\r?\n/, 1)[0] ?? "";
        const mode = detectExecutionMode(firstLine);
        const folder = vscode.workspace.getWorkspaceFolder(target.uri);
        const cwd = folder?.uri.fsPath ?? path.dirname(target.uri.fsPath);

        run.started(target);
        target.children.forEach((c) => run.started(c));

        const res = await runMdlTests(
          {
            filePath: target.uri.fsPath,
            workingDirectory: cwd,
            mode,
            runtime: runtimeCfg,
            timeoutMs,
          },
          runner
        );
        if (res.outcome.stdout) run.appendOutput(res.outcome.stdout.replace(/\r?\n/g, "\r\n"));
        if (res.outcome.stderr) run.appendOutput(res.outcome.stderr.replace(/\r?\n/g, "\r\n"));

        if (res.cases.length > 0 && target.children.size > 0) {
          target.children.forEach((child) => {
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
            new vscode.TestMessage((res.outcome.errorMessage ?? res.outcome.stderr) || "Tests failed"),
            res.outcome.durationMs
          );
        }
      }
      run.end();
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
      let cwd = folder?.uri.fsPath ?? path.dirname(doc.uri.fsPath);
      let args: string[] = [];
      let env: Record<string, string> | undefined;
      if (folder) {
        const proj = readProjectExecutionConfig(folder.uri.fsPath);
        if (!proj.ok) {
          void vscode.window.showErrorMessage(proj.error ?? "Invalid project configuration.");
          return;
        }
        if (proj.execution?.workingDirectory) {
          cwd = path.resolve(folder.uri.fsPath, proj.execution.workingDirectory);
        }
        args = proj.execution?.args ?? [];
        env = proj.execution?.env;
      }

      const mode = detectExecutionMode(doc.lineAt(0).text);
      await runInTerminal(
        runner,
        `MDL: ${path.basename(doc.fileName)}`,
        doc.fileName,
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
      const absEntry = path.resolve(folder.uri.fsPath, relEntry);
      if (!fs.existsSync(absEntry)) {
        void vscode.window.showErrorMessage(`Configured entry point does not exist: ${relEntry}`);
        return;
      }
      const openDoc = vscode.workspace.textDocuments.find((d) => d.fileName === absEntry);
      if (openDoc && !(await ensureSavedIfDirty(openDoc))) return;

      const cwd = proj.execution?.workingDirectory
        ? path.resolve(folder.uri.fsPath, proj.execution.workingDirectory)
        : folder.uri.fsPath;
      const firstLine = fs.readFileSync(absEntry, "utf8").split(/\r?\n/, 1)[0] ?? "";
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
      const targetDir = picked[0].fsPath;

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
        fs.writeFileSync(full, content, "utf8");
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
