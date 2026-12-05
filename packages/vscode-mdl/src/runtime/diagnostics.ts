import * as path from "node:path";
import * as vscode from "vscode";
import { RuntimeDiagnostic } from "@mdl-tools/runtime";

export const RUNTIME_DIAG_SOURCE = "mdl-runtime";

export class RuntimeDiagnosticManager {
  readonly collection: vscode.DiagnosticCollection;
  private generation = 0;
  private readonly lastEditAtGen = new Map<string, number>();

  constructor() {
    this.collection = vscode.languages.createDiagnosticCollection(RUNTIME_DIAG_SOURCE);
  }

  nextGeneration(): number {
    this.generation += 1;
    // Prune stale edit-generation entries from completed runs to keep map bounded
    for (const [uriStr, editGen] of this.lastEditAtGen.entries()) {
      if (editGen < this.generation - 1) {
        this.lastEditAtGen.delete(uriStr);
      }
    }
    return this.generation;
  }

  isCurrent(gen: number): boolean {
    return gen === this.generation;
  }

  clearAll(): void {
    this.collection.clear();
  }

  clearUri(uri: vscode.Uri): void {
    this.lastEditAtGen.set(uri.toString(), this.generation);
    this.collection.delete(uri);
  }

  clearFolderPrefix(folderFsPath: string): void {
    const prefix = folderFsPath.endsWith(path.sep) ? folderFsPath : folderFsPath + path.sep;
    const toDelete: vscode.Uri[] = [];
    this.collection.forEach((uri) => {
      if (uri.scheme === "file" && (uri.fsPath === folderFsPath || uri.fsPath.startsWith(prefix))) {
        toDelete.push(uri);
      }
    });
    for (const uri of toDelete) {
      this.collection.delete(uri);
      this.lastEditAtGen.delete(uri.toString());
    }
  }

  publishIfCurrent(
    gen: number,
    diags: RuntimeDiagnostic[],
    diagnosticBaseDir: string,
    fallbackUri: vscode.Uri
  ): void {
    if (!this.isCurrent(gen)) return;
    if (diags.length === 0) {
      if ((this.lastEditAtGen.get(fallbackUri.toString()) ?? -1) < gen) {
        this.collection.delete(fallbackUri);
      }
      return;
    }
    const grouped = new Map<string, vscode.Diagnostic[]>();
    for (const d of diags) {
      const targetPath = d.filePath
        ? path.resolve(diagnosticBaseDir, d.filePath)
        : fallbackUri.fsPath;
      const targetUri = vscode.Uri.file(targetPath);
      const key = targetUri.toString();
      const list = grouped.get(key) ?? [];
      const line = d.hasPosition && d.line !== undefined ? Math.max(0, d.line - 1) : 0;
      const col = d.hasPosition && d.column !== undefined ? Math.max(0, d.column - 1) : 0;
      const msg = d.hasPosition
        ? d.message
        : `[runtime diagnostic without source position] ${d.message}`;
      const diag = new vscode.Diagnostic(
        new vscode.Range(line, col, line, col + 1),
        msg,
        vscode.DiagnosticSeverity.Error
      );
      diag.source = RUNTIME_DIAG_SOURCE;
      list.push(diag);
      grouped.set(key, list);
    }
    for (const [uriStr, list] of grouped.entries()) {
      if ((this.lastEditAtGen.get(uriStr) ?? -1) >= gen) continue;
      this.collection.set(vscode.Uri.parse(uriStr), list);
    }
  }

  dispose(): void {
    this.collection.dispose();
  }
}
