import * as vscode from "vscode";
import { isLangMdlFirstLine } from "@mdl-tools/runtime";

async function checkAndSwitchDocument(document: vscode.TextDocument): Promise<void> {
  if (document.languageId !== "racket" && document.languageId !== "plaintext") {
    return;
  }
  const enabled = vscode.workspace
    .getConfiguration("mdl", document.uri)
    .get<boolean>("detectLangLine", true);
  if (!enabled) return;

  if (document.lineCount === 0) return;
  const firstLine = document.lineAt(0).text;
  if (isLangMdlFirstLine(firstLine)) {
    await vscode.languages.setTextDocumentLanguage(document, "mdl");
  }
}

export function registerLangDetection(context: vscode.ExtensionContext): void {
  for (const doc of vscode.workspace.textDocuments) {
    void checkAndSwitchDocument(doc);
  }
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      void checkAndSwitchDocument(doc);
    })
  );
}
