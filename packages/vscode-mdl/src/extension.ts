import * as vscode from "vscode";
import { AnalysisManager } from "./analysisManager";
import { ParseCache } from "./cache";
import { registerToggleObjectComment } from "./comment";
import { MdlFoldingRangeProvider } from "./folding";
import { MdlOnTypeFormattingProvider } from "./indent";
import { registerLangDetection } from "./langDetect";
import { registerManualCommands } from "./manual";
import {
  MdlCompletionProvider,
  MdlHoverProvider,
  MdlSignatureHelpProvider,
} from "./providers";

const MDL_SELECTOR: vscode.DocumentSelector = { language: "mdl" };

export function activate(context: vscode.ExtensionContext): void {
  const cache = new ParseCache();
  const analysisManager = new AnalysisManager();

  context.subscriptions.push(
    analysisManager,
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (doc.languageId === "mdl") {
        analysisManager.publishDiagnosticsNow(doc);
      }
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.languageId === "mdl") {
        analysisManager.scheduleDiagnostics(e.document);
      }
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      cache.delete(doc.uri);
      analysisManager.delete(doc.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("mdl")) {
        cache.clear();
        analysisManager.refreshAll();
      }
    })
  );

  for (const doc of vscode.workspace.textDocuments) {
    if (doc.languageId === "mdl") {
      analysisManager.publishDiagnosticsNow(doc);
    }
  }

  context.subscriptions.push(
    vscode.languages.registerFoldingRangeProvider(
      MDL_SELECTOR,
      new MdlFoldingRangeProvider(cache)
    ),
    vscode.languages.registerOnTypeFormattingEditProvider(
      MDL_SELECTOR,
      new MdlOnTypeFormattingProvider(cache),
      "\n"
    ),
    vscode.languages.registerHoverProvider(
      MDL_SELECTOR,
      new MdlHoverProvider(analysisManager)
    ),
    vscode.languages.registerCompletionItemProvider(
      MDL_SELECTOR,
      new MdlCompletionProvider(analysisManager),
      ".",
      ",",
      "<",
      "#",
      '"'
    ),
    vscode.languages.registerSignatureHelpProvider(
      MDL_SELECTOR,
      new MdlSignatureHelpProvider(analysisManager),
      " ",
      "\t"
    )
  );

  registerToggleObjectComment(context, cache);
  registerManualCommands(context, cache);
  registerLangDetection(context);
}

export function deactivate(): void {
  // No persistent background resources
}
