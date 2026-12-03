import * as vscode from "vscode";
import { DocumentNode, LineIndex, parse } from "@mdl-tools/syntax";

export interface CachedParse {
  version: number;
  doc: DocumentNode;
  lineIndex: LineIndex;
}

export class ParseCache {
  private readonly entries = new Map<string, CachedParse>();
  private readonly noticedLarge = new Set<string>();

  get(document: vscode.TextDocument): CachedParse {
    const key = document.uri.toString();
    const existing = this.entries.get(key);
    if (existing && existing.version === document.version) {
      return existing;
    }

    const maxFileSize = vscode.workspace
      .getConfiguration("mdl", document.uri)
      .get<number>("maxFileSize", 4_194_304);

    const text = document.getText();
    const doc = parse(text, { maxFileSize });
    const lineIndex = new LineIndex(text);
    const entry: CachedParse = { version: document.version, doc, lineIndex };
    this.entries.set(key, entry);

    if (doc.tooLarge && !this.noticedLarge.has(key)) {
      this.noticedLarge.add(key);
      void vscode.window.showInformationMessage(
        `MDL: File exceeds mdl.maxFileSize (${maxFileSize} chars); syntax features are disabled for this file.`
      );
    }
    return entry;
  }

  delete(uri: vscode.Uri): void {
    const key = uri.toString();
    this.entries.delete(key);
    this.noticedLarge.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.noticedLarge.clear();
  }
}
