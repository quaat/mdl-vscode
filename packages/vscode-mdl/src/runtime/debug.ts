import * as path from "node:path";
import * as vscode from "vscode";
import {
  assertTrustedLocalExecution,
  ensureSavedIfDirty,
  readUserScopedRuntimeConfig,
} from "./config";

export class MdlDebugConfigurationProvider
  implements vscode.DebugConfigurationProvider
{
  public provideDebugConfigurations(
    _folder: vscode.WorkspaceFolder | undefined
  ): vscode.DebugConfiguration[] {
    return [
      {
        type: "mdl",
        request: "launch",
        name: "Debug MDL File",
        program: "${file}",
        rootDir: "${workspaceFolder}",
        stopOnEntry: false,
      },
    ];
  }

  public resolveDebugConfiguration(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration
  ): vscode.ProviderResult<vscode.DebugConfiguration> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showErrorMessage(
        "MDL debugging is disabled in Restricted Mode. Trust this workspace to debug MDL programs."
      );
      return undefined;
    }

    const out: vscode.DebugConfiguration = { ...config };
    if (!out.type && !out.request && !out.name) {
      const editor = vscode.window.activeTextEditor;
      if (editor && editor.document.languageId === "mdl") {
        out.type = "mdl";
        out.request = "launch";
        out.name = "Debug MDL File";
        out.program = "${file}";
        out.rootDir = folder ? "${workspaceFolder}" : path.dirname(editor.document.uri.fsPath);
        out.stopOnEntry = false;
      }
    }

    if (!out.program) {
      const editor = vscode.window.activeTextEditor;
      if (editor && editor.document.languageId === "mdl") {
        out.program = editor.document.uri.fsPath;
      }
    }

    if (!out.program) {
      void vscode.window.showErrorMessage(
        "Cannot launch MDL debugger: open an MDL file or specify 'program' in launch.json."
      );
      return undefined;
    }

    return out;
  }

  public async resolveDebugConfigurationWithSubstitutedVariables(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration
  ): Promise<vscode.DebugConfiguration | undefined> {
    if (
      !assertTrustedLocalExecution(
        folder?.uri ?? vscode.Uri.file(String(config.program ?? ""))
      )
    ) {
      return undefined;
    }

    const programPath =
      typeof config.program === "string" ? path.resolve(config.program) : "";
    if (!programPath) {
      void vscode.window.showErrorMessage(
        "Cannot launch MDL debugger: missing 'program' path."
      );
      return undefined;
    }

    // Enforce saved-source discipline on the entry file and any dirty MDL files
    const targetUri = vscode.Uri.file(programPath);
    const openDoc = vscode.workspace.textDocuments.find(
      (d) => d.uri.fsPath === targetUri.fsPath
    );
    if (openDoc) {
      const saved = await ensureSavedIfDirty(openDoc);
      if (!saved) {
        return undefined;
      }
    }
    for (const doc of vscode.workspace.textDocuments) {
      if (
        doc.uri.scheme === "file" &&
        doc.languageId === "mdl" &&
        doc.isDirty &&
        doc.uri.fsPath !== targetUri.fsPath
      ) {
        const saved = await ensureSavedIfDirty(doc);
        if (!saved) {
          return undefined;
        }
      }
    }

    const userCfg = readUserScopedRuntimeConfig();
    const sanitized: vscode.DebugConfiguration = {
      ...config,
      program: programPath,
      rootDir:
        typeof config.rootDir === "string" && config.rootDir.trim() !== ""
          ? path.resolve(config.rootDir)
          : folder?.uri.fsPath ?? path.dirname(programPath),
      // Strictly user/machine-scoped runtime executables (never workspace-overridable)
      racketPath: userCfg.racketPath,
      mdlRacketPath:
        userCfg.mdlRacketPath ??
        (process.env.MDL_RACKET_DIR?.trim() || undefined),
    };

    return sanitized;
  }
}

export class MdlDebugAdapterDescriptorFactory
  implements vscode.DebugAdapterDescriptorFactory
{
  constructor(private readonly adapterScriptPath: string) {}

  public createDebugAdapterDescriptor(
    _session: vscode.DebugSession
  ): vscode.ProviderResult<vscode.DebugAdapterDescriptor> {
    if (!vscode.workspace.isTrusted) {
      throw new Error(
        "MDL debug adapter cannot start in an untrusted workspace (Restricted Mode)."
      );
    }
    return new vscode.DebugAdapterExecutable(process.execPath, [
      this.adapterScriptPath,
    ]);
  }
}

export function registerDebugFeatures(context: vscode.ExtensionContext): void {
  const adapterPath = context.asAbsolutePath(
    path.join("dist", "debugAdapter.js")
  );
  const configProvider = new MdlDebugConfigurationProvider();
  const factory = new MdlDebugAdapterDescriptorFactory(adapterPath);

  context.subscriptions.push(
    vscode.debug.registerDebugConfigurationProvider("mdl", configProvider),
    vscode.debug.registerDebugAdapterDescriptorFactory("mdl", factory)
  );
}
