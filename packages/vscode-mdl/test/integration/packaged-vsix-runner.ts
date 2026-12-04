import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

export async function run(): Promise<void> {
  const expectedVersion = process.env.MDL_EXPECTED_VERSION;
  const expectedExtDir = process.env.MDL_EXPECTED_EXT_DIR;
  assert.ok(expectedVersion, "MDL_EXPECTED_VERSION must be set");
  assert.ok(expectedExtDir, "MDL_EXPECTED_EXT_DIR must be set");

  const ext = vscode.extensions.getExtension("quaat.mdl-language");
  assert.ok(ext, "Expected quaat.mdl-language extension to be installed from VSIX");
  assert.strictEqual(
    (ext.packageJSON as { version?: string }).version,
    expectedVersion,
    "Installed VSIX version mismatch"
  );

  const realExtPath = fs.realpathSync(ext.extensionPath);
  const realExpectedDir = fs.realpathSync(expectedExtDir);
  assert.ok(
    realExtPath.startsWith(realExpectedDir + path.sep),
    `Expected extension to load from isolated dir ${realExpectedDir}, got ${realExtPath}`
  );

  await ext.activate();

  // Verify bundled runtime & data assets inside installed VSIX
  for (const rel of [
    "dist/extension.js",
    "dist/server.js",
    "data/manual-index.json",
    "schemas/mdl.project.schema.json",
    "syntaxes/mdl.tmLanguage.json",
  ]) {
    const full = path.join(ext.extensionPath, rel);
    assert.ok(fs.existsSync(full), `Missing bundled VSIX asset: ${rel}`);
  }
  const manualIndex = JSON.parse(
    fs.readFileSync(path.join(ext.extensionPath, "data", "manual-index.json"), "utf8")
  ) as { entries?: Record<string, unknown> };
  assert.ok(
    manualIndex.entries && Object.keys(manualIndex.entries).length >= 200,
    "Expected bundled manual-index.json entries"
  );

  // Verify manual & formatter commands registered
  const cmds = await vscode.commands.getCommands(true);
  assert.ok(cmds.includes("mdl.openManual"));
  assert.ok(cmds.includes("mdl.toggleObjectComment"));
  assert.ok(cmds.includes("mdl.checkRuntime"));
  assert.ok(cmds.includes("mdl.runCurrentFile"));
  assert.ok(cmds.includes("mdl.runProject"));
  assert.ok(cmds.includes("mdl.stopExecution"));
  assert.ok(cmds.includes("mdl.createProject"));

  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, "Expected workspace folder");

  // 1. LSP diagnostics, hover, completion, navigation
  const mainDoc = await vscode.workspace.openTextDocument(
    path.join(folder.uri.fsPath, "main.mdl")
  );
  assert.strictEqual(mainDoc.languageId, "mdl");
  await vscode.window.showTextDocument(mainDoc);

  let diags: vscode.Diagnostic[] = [];
  for (let i = 0; i < 60; i++) {
    diags = vscode.languages.getDiagnostics(mainDoc.uri);
    if (diags.some((d) => d.code === "MDL-SEM-004")) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(diags.some((d) => d.code === "MDL-SEM-004"), "Expected LSP MDL-SEM-004 diagnostic");

  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    mainDoc.uri,
    new vscode.Position(0, 2)
  );
  assert.ok(hovers && hovers.length >= 1, "Expected hover from bundled LSP");

  const comps = await vscode.commands.executeCommand<vscode.CompletionList>(
    "vscode.executeCompletionItemProvider",
    mainDoc.uri,
    new vscode.Position(0, 37)
  );
  assert.ok(comps && comps.items.some((i) => i.label === "X"), "Expected local completion");

  const defs = await vscode.commands.executeCommand<vscode.Location[]>(
    "vscode.executeDefinitionProvider",
    mainDoc.uri,
    new vscode.Position(1, 2)
  );
  assert.ok(defs && defs.length === 1 && defs[0].range.start.line === 0, "Expected definition");

  const refs = await vscode.commands.executeCommand<vscode.Location[]>(
    "vscode.executeReferenceProvider",
    mainDoc.uri,
    new vscode.Position(1, 2)
  );
  assert.ok(refs && refs.length >= 2, "Expected references");

  // 2. Formatting via bundled LSP
  const fmtDoc = await vscode.workspace.openTextDocument({
    language: "mdl",
    content: "<DEFINE FMT (X)\n<+ .X 1>>\n",
  });
  await vscode.window.showTextDocument(fmtDoc);
  const fmtEdits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
    "vscode.executeFormatDocumentProvider",
    fmtDoc.uri,
    { tabSize: 2, insertSpaces: true }
  );
  assert.ok(
    fmtEdits &&
      fmtEdits.length === 1 &&
      fmtEdits[0].range.start.line === 1 &&
      fmtEdits[0].range.start.character === 0 &&
      fmtEdits[0].range.end.line === 1 &&
      fmtEdits[0].range.end.character === 0 &&
      fmtEdits[0].newText === "  ",
    "Expected formatting edit at line 1 col 0 inserting 2 spaces"
  );

  // 3. Object-aware commenting
  const commentEditor = await vscode.window.showTextDocument(fmtDoc);
  commentEditor.selection = new vscode.Selection(0, 0, 0, 0);
  await vscode.commands.executeCommand("mdl.toggleObjectComment");
  assert.ok(fmtDoc.getText().startsWith(";<DEFINE"));
  await vscode.commands.executeCommand("mdl.toggleObjectComment");
  assert.ok(fmtDoc.getText().startsWith("<DEFINE"));

  // 4. Escaped-bracket grammar & language-configuration behavior
  const bracketDoc = await vscode.workspace.openTextDocument({
    language: "mdl",
    content: "(A !\\( B)\n",
  });
  const bracketEditor = await vscode.window.showTextDocument(bracketDoc);
  for (let i = 0; i < 50; i++) {
    bracketEditor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand("editor.action.jumpToBracket");
    if (bracketEditor.selection.active.character !== 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.strictEqual(bracketEditor.selection.active.line, 0);
  assert.strictEqual(bracketEditor.selection.active.character, 8);

  console.log(
    `[packaged-vsix] PASS: ${ext.id}@${expectedVersion} verified from ${realExtPath}`
  );
}
