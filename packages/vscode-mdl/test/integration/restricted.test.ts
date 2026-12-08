import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";

export async function runRestrictedChecks(): Promise<void> {
  assert.strictEqual(vscode.workspace.isTrusted, false);
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, "Expected untrusted workspace folder");

  const doc = await vscode.workspace.openTextDocument(
    path.join(folder.uri.fsPath, "sample.mdl")
  );
  assert.strictEqual(doc.languageId, "mdl");

  const editor = await vscode.window.showTextDocument(doc);
  const ranges = await vscode.commands.executeCommand<vscode.FoldingRange[]>(
    "vscode.executeFoldingRangeProvider",
    doc.uri
  );
  assert.ok(ranges && ranges.length >= 1);

  editor.selection = new vscode.Selection(0, 0, 0, 0);
  await vscode.commands.executeCommand("mdl.toggleObjectComment");
  assert.strictEqual(doc.getText(), ";<DEFINE FOO ()\n  1>\n");
  await vscode.commands.executeCommand("mdl.toggleObjectComment");
  assert.strictEqual(doc.getText(), "<DEFINE FOO ()\n  1>\n");

  // Verify LSP hover operates safely in Restricted Mode without executing code
  let hovers: vscode.Hover[] | undefined;
  for (let i = 0; i < 30; i++) {
    hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      doc.uri,
      new vscode.Position(0, 2)
    );
    if (hovers && hovers.length > 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(hovers && hovers.length >= 1);

  // Verify runtime execution and probing refuse cleanly in Restricted Mode
  const checkRes = await vscode.commands.executeCommand("mdl.checkRuntime");
  assert.strictEqual(checkRes, undefined, "Expected mdl.checkRuntime to return undefined in Restricted Mode");
  const runRes = await vscode.commands.executeCommand("mdl.runCurrentFile");
  assert.strictEqual(runRes, undefined, "Expected mdl.runCurrentFile to return undefined in Restricted Mode");
  const runProjRes = await vscode.commands.executeCommand("mdl.runProject");
  assert.strictEqual(runProjRes, undefined, "Expected mdl.runProject to return undefined in Restricted Mode");
  await vscode.commands.executeCommand("mdl.stopExecution");

  // Verify persistent listener commands refuse cleanly in Restricted Mode
  for (const cmd of [
    "mdl.startListener",
    "mdl.showListener",
    "mdl.evaluateSelection",
    "mdl.evaluateCurrentForm",
    "mdl.loadFileIntoListener",
    "mdl.interruptEvaluation",
    "mdl.resetListener",
  ]) {
    const res = await vscode.commands.executeCommand(cmd);
    assert.strictEqual(res, undefined, `Expected ${cmd} to return undefined in Restricted Mode`);
  }

  // Verify MDL debugging refuses cleanly in Restricted Mode via VS Code's debug API
  let startedAnySession = false;
  const startDisp = vscode.debug.onDidStartDebugSession(() => {
    startedAnySession = true;
  });
  let dbgTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const startedDbg = await Promise.race([
      Promise.resolve(
        vscode.debug.startDebugging(folder, {
          type: "mdl",
          request: "launch",
          name: "Restricted Debug Test",
          program: doc.uri.fsPath,
          rootDir: folder.uri.fsPath,
        })
      ),
      new Promise<false>((resolve) => {
        dbgTimer = setTimeout(() => resolve(false), 3000);
      }),
    ]);
    assert.strictEqual(
      startedDbg,
      false,
      "Expected vscode.debug.startDebugging to resolve false in Restricted Mode"
    );
    assert.strictEqual(
      startedAnySession,
      false,
      "Expected no debug session to start in Restricted Mode"
    );
    assert.strictEqual(
      vscode.debug.activeDebugSession,
      undefined,
      "Expected no active debug session in Restricted Mode"
    );
  } finally {
    if (dbgTimer) clearTimeout(dbgTimer);
    startDisp.dispose();
  }

  console.log("[restricted-mode] PASS: isTrusted=false, folding, commenting, LSP hover, execution, listener, and debugger refusal verified");
}
