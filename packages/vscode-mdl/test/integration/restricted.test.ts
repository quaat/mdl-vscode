import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  MdlDebugAdapterDescriptorFactory,
  MdlDebugConfigurationProvider,
} from "../../src/runtime/debug";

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

  // Verify MDL debugging refuses cleanly in Restricted Mode
  const dbgProvider = new MdlDebugConfigurationProvider();
  const resolvedDbg = dbgProvider.resolveDebugConfiguration(folder, {
    type: "mdl",
    request: "launch",
    name: "Restricted Debug Test",
    program: doc.uri.fsPath,
    rootDir: folder.uri.fsPath,
  });
  assert.strictEqual(resolvedDbg, undefined, "Expected MdlDebugConfigurationProvider to block launch in Restricted Mode");
  const dbgFactory = new MdlDebugAdapterDescriptorFactory("/nonexistent/debugAdapter.js");
  assert.throws(
    () => dbgFactory.createDebugAdapterDescriptor({} as vscode.DebugSession),
    /Restricted Mode|untrusted/i,
    "Expected MdlDebugAdapterDescriptorFactory to throw in Restricted Mode"
  );

  console.log("[restricted-mode] PASS: isTrusted=false, folding, commenting, LSP hover, execution, listener, and debugger refusal verified");
}
