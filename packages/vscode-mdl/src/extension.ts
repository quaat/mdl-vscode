import * as path from "node:path";
import * as vscode from "vscode";
import {
  CloseAction,
  ErrorAction,
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
} from "vscode-languageclient/node";
import { ParseCache } from "./cache";
import { registerToggleObjectComment } from "./comment";
import { MdlFoldingRangeProvider } from "./folding";
import { MdlOnTypeFormattingProvider } from "./indent";
import { registerLangDetection } from "./langDetect";
import { registerManualCommands } from "./manual";

const MDL_SELECTOR: vscode.DocumentSelector = { language: "mdl" };

let client: LanguageClient | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const cache = new ParseCache();

  // Client-side structural editing features remain active regardless of server state
  context.subscriptions.push(
    vscode.workspace.onDidCloseTextDocument((doc) => {
      cache.delete(doc.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("mdl")) {
        cache.clear();
      }
    }),
    vscode.languages.registerFoldingRangeProvider(
      MDL_SELECTOR,
      new MdlFoldingRangeProvider(cache)
    ),
    vscode.languages.registerOnTypeFormattingEditProvider(
      MDL_SELECTOR,
      new MdlOnTypeFormattingProvider(cache),
      "\n"
    )
  );

  registerToggleObjectComment(context, cache);
  registerManualCommands(context, cache);
  registerLangDetection(context);

  // Launch ONLY the extension-owned bundled language server (never workspace-configured executables)
  const serverModule = context.asAbsolutePath(path.join("dist", "server.js"));
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.stdio },
    debug: { module: serverModule, transport: TransportKind.stdio },
  };

  let restarts = 0;
  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ language: "mdl" }],
    synchronize: {
      configurationSection: "mdl",
      fileEvents: [
        vscode.workspace.createFileSystemWatcher("**/*.{mdl,mud}"),
        vscode.workspace.createFileSystemWatcher("**/mdl.project.json"),
      ],
    },
    errorHandler: {
      error: () => ({ action: ErrorAction.Continue }),
      closed: () => {
        restarts += 1;
        if (restarts <= 3) {
          return { action: CloseAction.Restart };
        }
        return { action: CloseAction.DoNotRestart };
      },
    },
  };

  client = new LanguageClient(
    "mdlLanguageServer",
    "MDL Language Server",
    serverOptions,
    clientOptions
  );

  context.subscriptions.push({
    dispose: () => {
      void client?.stop();
    },
  });

  try {
    await client.start();
  } catch {
    // Graceful fallback: basic client editing features remain operational
  }
}

export async function deactivate(): Promise<void> {
  if (client) {
    await client.stop();
    client = undefined;
  }
}
