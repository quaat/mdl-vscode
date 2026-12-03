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
  console.log("[restricted-mode] PASS: isTrusted=false, folding & commenting verified");
}
