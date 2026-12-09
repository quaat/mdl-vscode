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
  canonicalizeRootPath,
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
import { SelectableTestFile, resolveSelectedTestPlan } from "./testSelection";

const DEFAULT_TEST_PATTERN = "**/*test*.mdl";
const MAX_TEST_FILE_READ_BYTES = 1024 * 1024;
const MAX_DISCOVERED_TEST_FILES = 200;
const MAX_TOTAL_TEST_BYTES = 10 * 1024 * 1024;
const FS_WATCH_DEBOUNCE_MS = 150;
const DOC_CHANGE_DEBOUNCE_MS = 200;
const FS_BATCH_RESCAN_THRESHOLD = 50;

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
    const label = path.basename(entry.filePath);
    let fileItem = testController.items.get(fileItemId);
    if (!fileItem) {
      fileItem = testController.createTestItem(fileItemId, label, uri);
      testController.items.add(fileItem);
    } else if (fileItem.label !== label) {
      fileItem.label = label;
    }

    const seenChildIds = new Set<string>();
    const desiredChildIds = new Set<string>();
    const desiredChildren: Array<{ id: string; name: string; range: vscode.Range }> = [];
    for (const tc of entry.cases) {
      let childId = tc.id;
      if (seenChildIds.has(childId)) {
        childId = `${tc.id}#${tc.line}:${tc.column}`;
      }
      seenChildIds.add(childId);
      desiredChildIds.add(childId);
      const line0 = Math.max(0, tc.line - 1);
      desiredChildren.push({
        id: childId,
        name: tc.name,
        range: new vscode.Range(line0, 0, line0, 0),
      });
    }

    const toRemove: string[] = [];
    fileItem.children.forEach((existingChild) => {
      if (!desiredChildIds.has(existingChild.id)) {
        toRemove.push(existingChild.id);
      }
    });
    for (const id of toRemove) {
      fileItem.children.delete(id);
    }

    for (const desired of desiredChildren) {
      const existing = fileItem.children.get(desired.id);
      if (existing) {
        if (existing.label !== desired.name) {
          existing.label = desired.name;
        }
        if (
          !existing.range ||
          existing.range.start.line !== desired.range.start.line ||
          existing.range.start.character !== desired.range.start.character
        ) {
          existing.range = desired.range;
        }
      } else {
        const child = testController.createTestItem(desired.id, desired.name, uri);
        child.range = desired.range;
        fileItem.children.add(child);
      }
    }
  };

  const canonicalUriString = (filePath: string): string => {
    const canon = canonicalizeRootPath(filePath);
    return vscode.Uri.file(canon ?? path.resolve(filePath)).toString();
  };

  const refreshTestsForDocument = (doc: vscode.TextDocument): void => {
    if (doc.languageId !== "mdl" || doc.uri.scheme !== "file") return;
    const uriStr = canonicalUriString(doc.fileName);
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
        const fileItemsList: SelectableTestFile[] = [];
        const fileItemMap = new Map<string, vscode.TestItem>();
        testController.items.forEach((item) => {
          fileItemMap.set(item.id, item);
          const children: Array<{ id: string; label: string }> = [];
          item.children.forEach((c) => children.push({ id: c.id, label: c.label }));
          fileItemsList.push({ id: item.id, children });
        });

        const plans = resolveSelectedTestPlan(fileItemsList, request.include, request.exclude);
        if (plans.some((p) => p.isPartial)) {
          run.appendOutput(
            "Note: legacy MDL test execution runs the entire containing file; only the selected test(s) are reported (not isolated execution).\r\n"
          );
        }

        const myGen = diagManager.nextGeneration();
        diagManager.clearAll();

        for (const plan of plans) {
          if (token.isCancellationRequested) break;
          const target = fileItemMap.get(plan.fileId);
          if (!target || !target.uri || target.uri.scheme !== "file") continue;
          const selectedChildIdSet = new Set(plan.selectedChildIds);

          const doc = vscode.workspace.textDocuments.find(
            (d) => d.uri.toString() === target.uri?.toString()
          );
          if (doc && !(await ensureSavedIfDirty(doc))) {
            run.skipped(target);
            target.children.forEach((c) => {
              if (selectedChildIdSet.has(c.id)) run.skipped(c);
            });
            continue;
          }

          const folder = vscode.workspace.getWorkspaceFolder(target.uri);
          const proj = folder ? loadProjectExecutionConfig(folder.uri.fsPath) : undefined;
          if (proj && (!proj.ok || !proj.canonicalRoot)) {
            const errMsg = new vscode.TestMessage(proj.error ?? "Invalid mdl.project.json.");
            run.failed(target, errMsg);
            target.children.forEach((c) => {
              if (selectedChildIdSet.has(c.id)) run.failed(c, errMsg);
            });
            continue;
          }
          const canonicalRoot = proj?.canonicalRoot ?? path.dirname(target.uri.fsPath);

          const headerRes = readFirstLineWithinRoot(canonicalRoot, target.uri.fsPath);
          if (!headerRes.ok) {
            const errMsg = new vscode.TestMessage(headerRes.error);
            run.failed(target, errMsg);
            target.children.forEach((c) => {
              if (selectedChildIdSet.has(c.id)) run.failed(c, errMsg);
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
              if (selectedChildIdSet.has(c.id)) run.errored(c, trustMsg);
            });
            continue;
          }

          const discoveredNames = [...plan.selectedChildLabels];
          target.children.forEach((c) => {
            if (selectedChildIdSet.has(c.id)) {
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
              if (selectedChildIdSet.has(child.id)) run.errored(child, testMsg);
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
            if (!selectedChildIdSet.has(child.id)) return;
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

  const refreshSingleProjectFile = (uri: vscode.Uri): void => {
    if (uri.scheme !== "file") return;
    const uriStr = canonicalUriString(uri.fsPath);
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder || folder.uri.scheme !== "file") {
      projectDiscoveredFiles.delete(uriStr);
      reconcileTestItem(uriStr);
      return;
    }
    const proj = loadProjectExecutionConfig(folder.uri.fsPath);
    if (!proj.ok || !proj.canonicalRoot) {
      projectDiscoveredFiles.delete(uriStr);
      reconcileTestItem(uriStr);
      return;
    }
    const pathCheck = checkPathWithinRoot(proj.canonicalRoot, uri.fsPath);
    if (!pathCheck.ok) {
      projectDiscoveredFiles.delete(uriStr);
      reconcileTestItem(uriStr);
      return;
    }
    const rel = path.relative(proj.canonicalRoot, pathCheck.canonicalPath);
    const relPosix = rel.replace(/\\/g, "/");
    const matcher = compileGlob(proj.testPattern ?? DEFAULT_TEST_PATTERN);
    if (!matcher(relPosix)) {
      projectDiscoveredFiles.delete(uriStr);
      reconcileTestItem(uriStr);
      return;
    }

    let usedBytes = 0;
    let usedFiles = 0;
    for (const [k, v] of projectDiscoveredFiles.entries()) {
      if (k !== uriStr) {
        usedFiles += 1;
        usedBytes += v.byteLength;
      }
    }
    for (const [k, v] of openDocumentOverlays.entries()) {
      if (k !== uriStr && !projectDiscoveredFiles.has(k)) {
        usedFiles += 1;
        usedBytes += v.byteLength;
      }
    }
    if (usedFiles >= MAX_DISCOVERED_TEST_FILES || usedBytes >= MAX_TOTAL_TEST_BYTES) {
      return;
    }
    const remainingBytes = Math.min(MAX_TEST_FILE_READ_BYTES, MAX_TOTAL_TEST_BYTES - usedBytes);
    const readRes = readBoundedRegularFileWithinRoot(proj.canonicalRoot, rel, remainingBytes);
    if (!readRes.ok) {
      projectDiscoveredFiles.delete(uriStr);
      reconcileTestItem(uriStr);
      return;
    }
    const detailed = discoverTestsStaticDetailed(readRes.text, pathCheck.canonicalPath);
    if (detailed.truncated) {
      outputChannel?.appendLine(
        `[test-discovery] Truncated static test cases in ${pathCheck.canonicalPath} at limit.`
      );
    }
    const canonicalUriStr = vscode.Uri.file(pathCheck.canonicalPath).toString();
    projectDiscoveredFiles.set(canonicalUriStr, {
      filePath: pathCheck.canonicalPath,
      cases: detailed.tests,
      byteLength: readRes.byteLength,
    });
    reconcileTestItem(canonicalUriStr);
  };

  let fsDebounceTimer: NodeJS.Timeout | undefined;
  let pendingProjectRescan = false;
  const pendingFsUris = new Map<string, vscode.Uri>();
  const docDebounceTimers = new Map<string, NodeJS.Timeout>();

  const flushFsEvents = (): void => {
    fsDebounceTimer = undefined;
    const doFull = pendingProjectRescan || pendingFsUris.size > FS_BATCH_RESCAN_THRESHOLD;
    pendingProjectRescan = false;
    const uris = Array.from(pendingFsUris.values());
    pendingFsUris.clear();
    if (doFull) {
      discoverProjectTests();
      return;
    }
    for (const uri of uris) {
      refreshSingleProjectFile(uri);
    }
  };

  const scheduleFsFlush = (): void => {
    if (fsDebounceTimer) clearTimeout(fsDebounceTimer);
    fsDebounceTimer = setTimeout(flushFsEvents, FS_WATCH_DEBOUNCE_MS);
  };

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{mdl,mud}");
  const projectConfigWatcher = vscode.workspace.createFileSystemWatcher("**/mdl.project.json");
  const onWatcherEvent = (uri: vscode.Uri): void => {
    pendingFsUris.set(uri.toString(), uri);
    scheduleFsFlush();
  };
  const onProjectConfigEvent = (): void => {
    pendingProjectRescan = true;
    scheduleFsFlush();
  };

  context.subscriptions.push(
    testController,
    watcher,
    projectConfigWatcher,
    watcher.onDidCreate(onWatcherEvent),
    watcher.onDidDelete(onWatcherEvent),
    watcher.onDidChange(onWatcherEvent),
    projectConfigWatcher.onDidCreate(onProjectConfigEvent),
    projectConfigWatcher.onDidDelete(onProjectConfigEvent),
    projectConfigWatcher.onDidChange(onProjectConfigEvent),
    vscode.workspace.onDidChangeWorkspaceFolders((e) => {
      for (const removed of e.removed) {
        if (removed.uri.scheme === "file") {
          diagManager.clearFolderPrefix(removed.uri.fsPath);
        }
      }
      pendingProjectRescan = true;
      scheduleFsFlush();
    }),
    vscode.workspace.onDidOpenTextDocument(refreshTestsForDocument),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.uri.scheme !== "file") return;
      const uriStr = canonicalUriString(doc.fileName);
      const t = docDebounceTimers.get(uriStr);
      if (t) {
        clearTimeout(t);
        docDebounceTimers.delete(uriStr);
      }
      refreshTestsForDocument(doc);
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme !== "file") return;
      const uriStr = canonicalUriString(doc.fileName);
      const t = docDebounceTimers.get(uriStr);
      if (t) {
        clearTimeout(t);
        docDebounceTimers.delete(uriStr);
      }
      openDocumentOverlays.delete(uriStr);
      reconcileTestItem(uriStr);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      diagManager.clearUri(e.document.uri);
      if (e.document.languageId !== "mdl" || e.document.uri.scheme !== "file") return;
      const uriStr = canonicalUriString(e.document.fileName);
      const prev = docDebounceTimers.get(uriStr);
      if (prev) clearTimeout(prev);
      docDebounceTimers.set(
        uriStr,
        setTimeout(() => {
          docDebounceTimers.delete(uriStr);
          refreshTestsForDocument(e.document);
        }, DOC_CHANGE_DEBOUNCE_MS)
      );
    }),
    new vscode.Disposable(() => {
      if (fsDebounceTimer) {
        clearTimeout(fsDebounceTimer);
        fsDebounceTimer = undefined;
      }
      for (const t of docDebounceTimers.values()) {
        clearTimeout(t);
      }
      docDebounceTimers.clear();
    })
  );

  return testController;
}
