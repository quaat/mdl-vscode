import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  MdlRuntimeRunner,
  RunningSession,
  discoverTestsStatic,
  runMdlTests,
} from "@mdl-tools/runtime";
import {
  HARD_MAX_DIR_ENTRIES,
  HARD_MAX_TRAVERSAL_DEPTH,
  checkPathWithinRoot,
  compileGlob,
  readBoundedRegularFileWithinRoot,
} from "@mdl-tools/workspace";
import {
  assertTrustedLocalExecution,
  detectExecutionMode,
  ensureSavedIfDirty,
  loadProjectExecutionConfig,
  readFirstLineWithinRoot,
  readUserScopedRuntimeConfig,
} from "./config";
import { RuntimeDiagnosticManager } from "./diagnostics";

const DEFAULT_TEST_PATTERN = "**/*test*.mdl";
const MAX_TEST_FILE_READ_BYTES = 1024 * 1024;
const MAX_DISCOVERED_TEST_FILES = 200;
const MAX_TOTAL_TEST_BYTES = 10 * 1024 * 1024;

function collectWorkspaceTestFiles(
  canonicalRoot: string,
  pattern: string,
  maxFiles: number
): string[] {
  const matcher = compileGlob(pattern);
  const results: string[] = [];
  let dirEntries = 0;

  const walk = (dir: string, depth: number): void => {
    if (
      depth > HARD_MAX_TRAVERSAL_DEPTH ||
      results.length >= maxFiles ||
      dirEntries >= HARD_MAX_DIR_ENTRIES
    ) {
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (dirEntries >= HARD_MAX_DIR_ENTRIES || results.length >= maxFiles) break;
      dirEntries += 1;
      if (entry.isSymbolicLink()) continue;
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        const rel = path.relative(canonicalRoot, full).replace(/\\/g, "/");
        if (matcher(rel)) {
          results.push(full);
        }
      }
    }
  };

  walk(canonicalRoot, 0);
  return results;
}

export function registerMdlTestController(
  context: vscode.ExtensionContext,
  runner: MdlRuntimeRunner,
  diagManager: RuntimeDiagnosticManager
): vscode.TestController {
  const testController = vscode.tests.createTestController("mdl-tests", "MDL Tests");

  const upsertTestItemsForFile = (filePath: string, text: string): void => {
    const uri = vscode.Uri.file(filePath);
    const fileItemId = uri.toString();
    const baseName = path.basename(filePath).toLowerCase();
    const discovered = discoverTestsStatic(text, filePath);
    if (discovered.length === 0 && !baseName.includes("test")) {
      testController.items.delete(fileItemId);
      return;
    }
    const fileItem = testController.createTestItem(
      fileItemId,
      path.basename(filePath),
      uri
    );
    for (const tc of discovered) {
      const child = testController.createTestItem(tc.id, tc.name, uri);
      const line0 = Math.max(0, tc.line - 1);
      child.range = new vscode.Range(line0, 0, line0, 0);
      fileItem.children.add(child);
    }
    testController.items.add(fileItem);
  };

  const refreshTestsForDocument = (doc: vscode.TextDocument): void => {
    if (doc.languageId !== "mdl" || doc.uri.scheme !== "file") return;
    upsertTestItemsForFile(doc.fileName, doc.getText());
  };

  const discoverProjectTests = (): void => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    let remainingFiles = MAX_DISCOVERED_TEST_FILES;
    let remainingBytes = MAX_TOTAL_TEST_BYTES;
    for (const folder of folders) {
      if (remainingFiles <= 0 || remainingBytes <= 0) break;
      if (folder.uri.scheme !== "file") continue;
      const proj = loadProjectExecutionConfig(folder.uri.fsPath);
      if (!proj.ok || !proj.canonicalRoot) continue;
      const pattern = proj.testPattern ?? DEFAULT_TEST_PATTERN;
      const files = collectWorkspaceTestFiles(proj.canonicalRoot, pattern, remainingFiles);
      for (const file of files) {
        if (remainingFiles <= 0 || remainingBytes <= 0) break;
        const pathCheck = checkPathWithinRoot(proj.canonicalRoot, file);
        if (!pathCheck.ok) continue;
        const rel = path.relative(proj.canonicalRoot, pathCheck.canonicalPath);
        const readRes = readBoundedRegularFileWithinRoot(
          proj.canonicalRoot,
          rel,
          Math.min(MAX_TEST_FILE_READ_BYTES, remainingBytes)
        );
        remainingFiles -= 1;
        if (readRes.ok) {
          remainingBytes -= readRes.byteLength;
          upsertTestItemsForFile(pathCheck.canonicalPath, readRes.text);
        }
      }
    }
  };

  testController.refreshHandler = () => {
    discoverProjectTests();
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
        const timeoutMs = Math.max(
          1000,
          Math.min(600_000, Number.isFinite(rawTimeout) ? rawTimeout : 30_000)
        );
        const excludedIds = new Set((request.exclude ?? []).map((i) => i.id));

        const items: vscode.TestItem[] = [];
        if (request.include) {
          items.push(...request.include);
        } else {
          testController.items.forEach((item) => items.push(item));
        }

        const seenFiles = new Set<string>();
        const myGen = diagManager.nextGeneration();
        diagManager.clearAll();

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
            target.children.forEach((c) => run.skipped(c));
            continue;
          }

          const folder = vscode.workspace.getWorkspaceFolder(target.uri);
          const rootForCheck = folder?.uri.fsPath ?? path.dirname(target.uri.fsPath);
          const proj = folder ? loadProjectExecutionConfig(folder.uri.fsPath) : undefined;
          const canonicalRoot = proj?.canonicalRoot ?? rootForCheck;

          const headerRes = readFirstLineWithinRoot(canonicalRoot, target.uri.fsPath);
          if (!headerRes.ok) {
            run.failed(target, new vscode.TestMessage(headerRes.error));
            target.children.forEach((c) => run.failed(c, new vscode.TestMessage(headerRes.error)));
            continue;
          }
          const mode = detectExecutionMode(headerRes.firstLine);

          const discoveredNames: string[] = [];
          target.children.forEach((c) => {
            if (!excludedIds.has(c.id)) {
              discoveredNames.push(c.label);
              run.started(c);
            }
          });
          run.started(target);

          let res;
          try {
            res = await runMdlTests(
              {
                filePath: headerRes.canonicalPath,
                workingDirectory: canonicalRoot,
                mode,
                runtime: runtimeCfg,
                env: proj?.execution?.env,
                timeoutMs,
                discoveredNames,
                onSession: (s: RunningSession) => {
                  activeSession = s;
                  if (token.isCancellationRequested) s.cancel();
                },
              },
              runner
            );
          } catch (err) {
            activeSession = undefined;
            const msg = err instanceof Error ? err.message : String(err);
            const testMsg = new vscode.TestMessage(msg);
            target.children.forEach((child) => {
              if (!excludedIds.has(child.id)) run.errored(child, testMsg);
            });
            run.errored(target, testMsg);
            continue;
          }
          activeSession = undefined;

          if (res.outcome.stdout) run.appendOutput(res.outcome.stdout.replace(/\r?\n/g, "\r\n"));
          if (res.outcome.stderr) run.appendOutput(res.outcome.stderr.replace(/\r?\n/g, "\r\n"));

          const diagBase =
            mode === "fload-loader" ? canonicalRoot : path.dirname(headerRes.canonicalPath);
          diagManager.publishIfCurrent(myGen, res.outcome.diagnostics, diagBase, target.uri);

          target.children.forEach((child) => {
            if (excludedIds.has(child.id)) return;
            const match = res.cases.find((c) => c.name === child.label);
            if (!match) {
              run.failed(child, new vscode.TestMessage("Test did not report a result."));
            } else if (match.status === "passed") {
              run.passed(child);
            } else if (match.status === "skipped") {
              run.skipped(child);
            } else {
              run.failed(child, new vscode.TestMessage(match.message ?? "Test failed"));
            }
          });

          if (res.status === "passed") {
            run.passed(target, res.outcome.durationMs);
          } else if (res.status === "cancelled") {
            run.errored(target, new vscode.TestMessage("Test run cancelled."), res.outcome.durationMs);
          } else {
            const detail =
              res.outcome.errorMessage ??
              (res.malformedLines.length > 0
                ? `Malformed test marker(s): ${res.malformedLines.join("; ")}`
                : res.duplicateNames.length > 0
                  ? `Duplicate test marker(s): ${res.duplicateNames.join(", ")}`
                  : res.outcome.stderr || "Tests failed");
            run.failed(target, new vscode.TestMessage(detail), res.outcome.durationMs);
          }
        }
      } finally {
        cancelSub.dispose();
        run.end();
      }
    },
    true
  );

  // Static-only initial discovery (zero evaluation)
  discoverProjectTests();
  for (const doc of vscode.workspace.textDocuments) {
    refreshTestsForDocument(doc);
  }

  context.subscriptions.push(
    testController,
    vscode.workspace.onDidOpenTextDocument(refreshTestsForDocument),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      testController.items.delete(doc.uri.toString());
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      diagManager.clearUri(e.document.uri);
      refreshTestsForDocument(e.document);
    })
  );

  return testController;
}
