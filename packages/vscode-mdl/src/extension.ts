import * as vscode from "vscode";
import { ParseCache } from "./cache";
import { registerToggleObjectComment } from "./comment";
import { MdlFoldingRangeProvider } from "./folding";
import { MdlOnTypeFormattingProvider } from "./indent";
import { registerLangDetection } from "./langDetect";
import { registerManualCommands } from "./manual";

const MDL_SELECTOR: vscode.DocumentSelector = { language: "mdl" };

export function activate(context: vscode.ExtensionContext): void {
  const cache = new ParseCache();

  context.subscriptions.push(
    vscode.workspace.onDidCloseTextDocument((doc) => {
      cache.delete(doc.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("mdl")) {
        cache.clear();
      }
    })
  );

  context.subscriptions.push(
    vscode.languages.registerFoldingRangeProvider(
      MDL_SELECTOR,
      new MdlFoldingRangeProvider(cache)
    )
  );

  context.subscriptions.push(
    vscode.languages.registerOnTypeFormattingEditProvider(
      MDL_SELECTOR,
      new MdlOnTypeFormattingProvider(cache),
      "\n"
    )
  );

  registerToggleObjectComment(context, cache);
  registerManualCommands(context, cache);
  registerLangDetection(context);
}

export function deactivate(): void {
  // No persistent background resources
}
