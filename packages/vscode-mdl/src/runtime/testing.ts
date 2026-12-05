import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  MdlRuntimeRunner,
  RunningSession,
  TestCaseInfo,
  discoverTestsStaticDetailed,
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

interface DiscoveredTestEntry {
  filePath: string;
  cases: TestCaseInfo[];
  byteLength: number;
}

function collectWorkspaceTestFiles(
  canonicalRoot: string,
  pattern: string,
  maxFiles: number
): { files: string[]; truncated: boolean } {
  const matcher = compileGlob(pattern);
  const results: string[] = [];
  let dirEntries = 0;
  let truncated = false;

  const walk = (dir: string, depth: number): void => {
    if (depth > HARD_MAX_TRAVERSAL_DEPTH) {
      truncated = true;
      return;
    }
    if (results.length >= maxFiles || dirEntries >= HARD_MAX_DIR_ENTRIES) {
      truncated = true;
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (dirEntries >= HARD_MAX_DIR_ENTRIES || results.length >= maxFiles) {
        truncated = true;
        break;
      }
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
  return { files: results, truncated };
}

export function registerMdlTestController(
  context: vscode.ExtensionContext,
  runner: MdlRuntimeRunner,
  diagManager: RuntimeDiagnosticManager,
  outputChannel?: vscode.OutputChannel
): vscode.TestController {
  const testController = vscode.tests.createTestController("mdl-tests", "MDL Tests");
  const projectDiscoveredFiles = new Map<string, DiscoveredTestEntry>();
  const openDocumentOverlays = new Map<string, DiscoveredTestEntry>();
  let reportedTruncation = false;

  const reconcileTestItem = (fileItemId: string): void => {
    const entry = openDocumentOverlays.get(fileItemId) ?? projectDiscoveredFiles.get(fileItemId);
    if (!entry) {
      testController.items.delete(fileItemId);
      return;
    }
    const baseName = path.basename(entry.filePath).toLowerCase();
    if (entry.cases.length === 0 && !baseName.includes("test")) {
      testController.items.delete(fileItemId);
      return;
    }
    const uri = vscode.Uri.file(entry.filePath);
    const fileItem = testController.createTestItem(
      fileItemId,
      path.basename(entry.filePath),
      uri
    );
    const seenChildIds = new Set<string>();
    for (const tc of entry.cases) {
      let childId = tc.id;
      if (seenChildIds.has(childId)) {
        childId = `${tc.id}#${tc.line}:${tc.column}`;
      }
      seenChildIds.add(childId);
      const child = testController.createTestItem(childId, tc.name, uri);
      const line0 = Math.max(0, tc.line - 1);
      child.range = new vscode.Range(line0, 0, line0, 0);
      fileItem.children.add(child);
    }
    testController.items.add(fileItem);
  };

  const refreshTestsForDocument = (doc: vscode.TextDocument): void => {
    if (doc.languageId !== "mdl" || doc.uri.scheme !== "file") return;
    const uriStr = doc.uri.toString();
    const byteLength = Buffer.byteLength(doc.getText(), "utf8");
    const totalUsedFiles = projectDiscoveredFiles.size + (openDocumentOverlays.has(uriStr) ? 0 : 1);
    let totalUsedBytes = byteLength;
    for (const [k, v] of openDocumentOverlays.entries()) {
      if (k !== uriStr) totalUsedBytes += v.byteLength;
    }
    for (const [k, v] of projectDiscoveredFiles.entries()) {
      if (k !== uriStr && !openDocumentOverlays.has(k)) totalUsedBytes += v.byteLength;
    }
    if (totalUsedFiles > MAX_DISCOVERED_TEST_FILES || totalUsedBytes > MAX_TOTAL_TEST_BYTES) {
      outputChannel?.appendLine(
        `[test-discovery] Skipping overlay for ${doc.fileName}: shared test discovery budget exceeded.`
      );
      return;
    }
    const detailed = discoverTestsStaticDetailed(doc.getText(), doc.fileName);
    if (detailed.truncated) {
      outputChannel?.appendLine(
        `[test-discovery] Truncated static test cases in ${doc.fileName} at limit.`
      );
    }
    openDocumentOverlays.set(uriStr, {
      filePath: doc.fileName,
      cases: detailed.tests,
      byteLength,
    });
    reconcileTestItem(uriStr);
  };

  const discoverProjectTests = (): void => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    projectDiscoveredFiles.clear();

    let remainingFiles = MAX_DISCOVERED_TEST_FILES;
    let remainingBytes = MAX_TOTAL_TEST_BYTES;
    for (const overlay of openDocumentOverlays.values()) {
      remainingFiles = Math.max(0, remainingFiles - 1);
      remainingBytes = Math.max(0, remainingBytes - overlay.byteLength);
    }

    let truncated = false;
    for (const folder of folders) {
      if (remainingFiles <= 0 || remainingBytes <= 0) {
        truncated = true;
        break;
      }
      if (folder.uri.scheme !== "file") continue;
      const proj = loadProjectExecutionConfig(folder.uri.fsPath);
      if (!proj.ok || !proj.canonicalRoot) continue;
      const pattern = proj.testPattern ?? DEFAULT_TEST_PATTERN;
      const collected = collectWorkspaceTestFiles(proj.canonicalRoot, pattern, remainingFiles);
      if (collected.truncated) truncated = true;
      for (const file of collected.files) {
        if (remainingFiles <= 0 || remainingBytes <= 0) {
          truncated = true;
          break;
        }
        const pathCheck = checkPathWithinRoot(proj.canonicalRoot, file);
        if (!pathCheck.ok) continue;
        const rel = path.relative(proj.canonicalRoot, pathCheck.canonicalPath);
        const readRes = readBoundedRegularFileWithinRoot(
          proj.canonicalRoot,
          rel,
          Math.min(MAX_TEST_FILE_READ_BYTES, remainingBytes)
        );
        remainingFiles -= 1;
        if (!readRes.ok) {
          if (readRes.code === "too-large") truncated = true;
          continue;
        }
        remainingBytes -= readRes.byteLength;
        const detailed = discoverTestsStaticDetailed(readRes.text, pathCheck.canonicalPath);
        if (detailed.truncated) truncated = true;
        const uriStr = vscode.Uri.file(pathCheck.canonicalPath).toString();
        projectDiscoveredFiles.set(uriStr, {
          filePath: pathCheck.canonicalPath,
          cases: detailed.tests,
          byteLength: readRes.byteLength,
        });
      }
    }

    // Reconcile all active project + overlay items and remove deleted/obsolete items
    const allIds = new Set<string>();
    testController.items.forEach((item) => allIds.add(item.id));
    for (const id of projectDiscoveredFiles.keys()) allIds.add(id);
    for (const id of openDocumentOverlays.keys()) allIds.add(id);
    for (const id of allIds) {
      reconcileTestItem(id);
    }

    if (truncated) {
      const msg =
        "MDL test discovery was truncated by workspace safety limits (max 200 files / 10 MiB / 500 tests per file).";
      outputChannel?.appendLine(`[test-discovery] ${msg}`);
      if (!reportedTruncation) {
        reportedTruncation = true;
        void vscode.window.showWarningMessage(msg);
      }
    } else {
      reportedTruncation = false;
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
          if (request.include.some((i) => i.parent !== undefined)) {
            run.appendOutput(
              "Note: running an individual test executes its containing file; unselected tests are excluded from reporting.\r\n"
            );
          }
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
          const proj = folder ? loadProjectExecutionConfig(folder.uri.fsPath) : undefined;
          if (proj && (!proj.ok || !proj.canonicalRoot)) {
            const errMsg = new vscode.TestMessage(proj.error ?? "Invalid mdl.project.json.");
            run.failed(target, errMsg);
            target.children.forEach((c) => {
              if (!excludedIds.has(c.id)) run.failed(c, errMsg);
            });
            continue;
          }
          const canonicalRoot = proj?.canonicalRoot ?? path.dirname(target.uri.fsPath);

          const headerRes = readFirstLineWithinRoot(canonicalRoot, target.uri.fsPath);
          if (!headerRes.ok) {
            const errMsg = new vscode.TestMessage(headerRes.error);
            run.failed(target, errMsg);
            target.children.forEach((c) => {
              if (!excludedIds.has(c.id)) run.failed(c, errMsg);
            });
            continue;
          }
          const mode = detectExecutionMode(headerRes.firstLine);

          if (!assertTrustedLocalExecution(target.uri)) {
            const trustMsg = new vscode.TestMessage(
              "Execution refused: workspace is not trusted or file is not local."
            );
            run.errored(target, trustMsg);
            target.children.forEach((c) => {
              if (!excludedIds.has(c.id)) run.errored(c, trustMsg);
            });
            continue;
          }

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
            if (res.status === "cancelled") {
              run.errored(child, new vscode.TestMessage("Test run cancelled."));
              return;
            }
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
          } else if (res.status === "no-tests") {
            run.errored(
              target,
              new vscode.TestMessage("No MDL tests were discovered or reported in this file."),
              res.outcome.durationMs
            );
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

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{mdl,mud}");
  const onWatcherEvent = (): void => {
    discoverProjectTests();
  };

  context.subscriptions.push(
    testController,
    watcher,
    watcher.onDidCreate(onWatcherEvent),
    watcher.onDidDelete(onWatcherEvent),
    watcher.onDidChange(onWatcherEvent),
    vscode.workspace.onDidChangeWorkspaceFolders((e) => {
      for (const removed of e.removed) {
        if (removed.uri.scheme === "file") {
          diagManager.clearFolderPrefix(removed.uri.fsPath);
        }
      }
      discoverProjectTests();
    }),
    vscode.workspace.onDidOpenTextDocument(refreshTestsForDocument),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      const uriStr = doc.uri.toString();
      openDocumentOverlays.delete(uriStr);
      reconcileTestItem(uriStr);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      diagManager.clearUri(e.document.uri);
      refreshTestsForDocument(e.document);
    })
  );

  return testController;
}
