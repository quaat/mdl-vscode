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
import { disposeRuntimeFeatures, registerRuntimeFeatures } from "./runtime/index";

const MDL_SELECTOR: vscode.DocumentSelector = { language: "mdl" };

let client: LanguageClient | undefined;

function readExplicitMdlSettings(scopeUri?: vscode.Uri): Record<string, unknown> {
  const cfg = vscode.workspace.getConfiguration("mdl", scopeUri);
  const explicit = <T>(key: string): T | undefined => {
    const info = cfg.inspect<T>(key);
    if (!info) return undefined;
    return (
      info.workspaceFolderLanguageValue ??
      info.workspaceFolderValue ??
      info.workspaceLanguageValue ??
      info.workspaceValue ??
      info.globalLanguageValue ??
      info.globalValue
    );
  };

  const out: Record<string, unknown> = {};
  const maxFileSize = explicit<number>("maxFileSize");
  if (maxFileSize !== undefined) out.maxFileSize = maxFileSize;

  const profile = explicit<string>("analysis.profile");
  if (profile !== undefined) {
    out.analysis = { profile };
  }

  const rules = explicit<Record<string, unknown>>("diagnostics.rules");
  const styleRules = explicit<Record<string, unknown>>("diagnostics.styleRules");
  if (rules !== undefined || styleRules !== undefined) {
    out.diagnostics = {
      ...(rules !== undefined ? { rules } : {}),
      ...(styleRules !== undefined ? { styleRules } : {}),
    };
  }

  const indentSize = explicit<number>("format.indentSize");
  const useTabs = explicit<boolean>("format.useTabs");
  if (indentSize !== undefined || useTabs !== undefined) {
    out.format = {
      ...(indentSize !== undefined ? { indentSize } : {}),
      ...(useTabs !== undefined ? { useTabs } : {}),
    };
  }
  return out;
}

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
  const outputChannel = vscode.window.createOutputChannel("MDL Language Server");
  const mdlWatcher = vscode.workspace.createFileSystemWatcher("**/*.{mdl,mud}");
  const cfgWatcher = vscode.workspace.createFileSystemWatcher("**/mdl.project.json");
  context.subscriptions.push(outputChannel, mdlWatcher, cfgWatcher);

  const serverModule = context.asAbsolutePath(path.join("dist", "server.js"));
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.stdio },
    debug: { module: serverModule, transport: TransportKind.stdio },
  };

  let restarts = 0;
  let restartNoticeShown = false;
  const notifyServerFailure = (reason: string) => {
    outputChannel.appendLine(`[MDL Language Server] ${reason}`);
    if (restartNoticeShown) return;
    restartNoticeShown = true;
    void vscode.window
      .showWarningMessage(
        "MDL Language Server stopped or failed to start; basic syntax and editing features remain active.",
        "Show Output"
      )
      .then((choice) => {
        if (choice === "Show Output") outputChannel.show(true);
      });
  };

  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ language: "mdl" }],
    outputChannel,
    synchronize: {
      configurationSection: "mdl",
      fileEvents: [mdlWatcher, cfgWatcher],
    },
    middleware: {
      workspace: {
        configuration: (params) => {
          return params.items.map((item) => {
            if (item.section !== "mdl") {
              return {};
            }
            const scope = item.scopeUri ? vscode.Uri.parse(item.scopeUri) : undefined;
            return readExplicitMdlSettings(scope);
          });
        },
      },
    },
    errorHandler: {
      error: () => ({ action: ErrorAction.Continue }),
      closed: () => {
        restarts += 1;
        if (restarts <= 3) {
          return { action: CloseAction.Restart };
        }
        notifyServerFailure("Language server exceeded maximum restart attempts (3).");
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

  registerRuntimeFeatures(context);

  try {
    await client.start();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    notifyServerFailure(`Startup failed: ${msg}`);
  }
}

export async function deactivate(): Promise<void> {
  await disposeRuntimeFeatures();
  if (client) {
    await client.stop();
    client = undefined;
  }
}
