import * as path from "node:path";
import * as vscode from "vscode";
import { canonicalizeRootPath, checkPathWithinRoot } from "@mdl-tools/workspace";
import {
  assertTrustedLocalExecution,
  detectExecutionMode,
  ensureSavedIfDirty,
  readFirstLineWithinRoot,
  readUserScopedRuntimeConfig,
  validateExecutionDirectory,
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
    const rawProgram =
      typeof config.program === "string" ? config.program.trim() : "";
    if (!rawProgram) {
      void vscode.window.showErrorMessage(
        "Cannot launch MDL debugger: missing 'program' path."
      );
      return undefined;
    }

    if (
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawProgram) &&
      !/^[a-zA-Z]:[\\/]/.test(rawProgram)
    ) {
      if (rawProgram.toLowerCase().startsWith("file://")) {
        void vscode.window.showErrorMessage(
          `Cannot launch MDL debugger: 'program' must be a local filesystem path, not a URI ('${rawProgram}').`
        );
      } else {
        void vscode.window.showErrorMessage(
          `Cannot launch MDL debugger: 'program' requires a local filesystem file, but got '${rawProgram}'.`
        );
      }
      return undefined;
    }

    const programUri = vscode.Uri.file(path.resolve(rawProgram));
    if (
      !assertTrustedLocalExecution(folder?.uri ?? programUri) ||
      (folder && !assertTrustedLocalExecution(programUri))
    ) {
      return undefined;
    }

    const rawRootDir =
      typeof config.rootDir === "string" && config.rootDir.trim() !== ""
        ? config.rootDir.trim()
        : folder?.uri.fsPath ?? path.dirname(path.resolve(rawProgram));
    const canonicalRoot = canonicalizeRootPath(rawRootDir);
    if (!canonicalRoot) {
      void vscode.window.showErrorMessage(
        `Cannot launch MDL debugger: 'rootDir' does not exist or is invalid: ${rawRootDir}`
      );
      return undefined;
    }

    const dirCheck = validateExecutionDirectory(canonicalRoot, canonicalRoot);
    if (!dirCheck.ok) {
      void vscode.window.showErrorMessage(
        `Cannot launch MDL debugger: ${dirCheck.error}`
      );
      return undefined;
    }

    const preEntryCheck = readFirstLineWithinRoot(
      canonicalRoot,
      path.resolve(canonicalRoot, rawProgram)
    );
    if (!preEntryCheck.ok) {
      void vscode.window.showErrorMessage(
        `Cannot launch MDL debugger: ${preEntryCheck.error}`
      );
      return undefined;
    }

    // Enforce saved-source discipline on the entry file and any dirty MDL files within rootDir
    const targetPath = preEntryCheck.canonicalPath;
    let savedTarget = false;
    const openDoc = vscode.workspace.textDocuments.find((d) => {
      if (d.uri.scheme !== "file") return false;
      if (d.uri.fsPath === targetPath) return true;
      const check = checkPathWithinRoot(canonicalRoot, d.uri.fsPath);
      return check.ok && check.canonicalPath === targetPath;
    });
    if (openDoc) {
      const wasDirty = openDoc.isDirty;
      const saved = await ensureSavedIfDirty(openDoc, "Debug");
      if (!saved) {
        return undefined;
      }
      savedTarget = wasDirty;
    }
    for (const doc of vscode.workspace.textDocuments) {
      if (
        doc.uri.scheme === "file" &&
        doc.languageId === "mdl" &&
        doc.isDirty
      ) {
        const docCheck = checkPathWithinRoot(canonicalRoot, doc.uri.fsPath);
        if (!docCheck.ok || docCheck.canonicalPath === targetPath) {
          continue;
        }
        const saved = await ensureSavedIfDirty(doc, "Debug");
        if (!saved) {
          return undefined;
        }
      }
    }

    const entryCheck = savedTarget
      ? readFirstLineWithinRoot(canonicalRoot, targetPath)
      : preEntryCheck;
    if (!entryCheck.ok) {
      void vscode.window.showErrorMessage(
        `Cannot launch MDL debugger: ${entryCheck.error}`
      );
      return undefined;
    }

    const mode =
      config.mode === "lang-mdl" || config.mode === "fload-loader"
        ? config.mode
        : detectExecutionMode(entryCheck.firstLine);
    const userCfg = readUserScopedRuntimeConfig();
    const sanitized: vscode.DebugConfiguration = {
      type: typeof config.type === "string" ? config.type : "mdl",
      request: typeof config.request === "string" ? config.request : "launch",
      name:
        typeof config.name === "string" && config.name.trim() !== ""
          ? config.name
          : "Debug MDL File",
      program: entryCheck.canonicalPath,
      rootDir: canonicalRoot,
      mode,
      stopOnEntry: Boolean(config.stopOnEntry),
      // Strictly user/machine-scoped runtime executables (never workspace-overridable)
      racketPath: userCfg.racketPath,
      ...(userCfg.mdlRacketPath
        ? { mdlRacketPath: userCfg.mdlRacketPath }
        : {}),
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
    return new vscode.DebugAdapterExecutable(
      process.execPath,
      [this.adapterScriptPath],
      { env: { ELECTRON_RUN_AS_NODE: "1" } }
    );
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
