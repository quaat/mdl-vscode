import * as vscode from "vscode";
import {
  DEFAULT_MAX_FILE_SIZE,
  DocumentNode,
  HARD_MAX_FILE_SIZE,
  LineIndex,
  parse,
} from "@mdl-tools/syntax";

export interface CachedParse {
  version: number;
  length: number;
  doc: DocumentNode;
  lineIndex: LineIndex;
}

export const CACHE_MAX_ENTRIES = 32;
export const CACHE_MAX_TOTAL_CHARS = 16_777_216;

export class ParseCache {
  private readonly entries = new Map<string, CachedParse>();
  private readonly noticedLarge = new Set<string>();
  private totalChars = 0;

  get(document: vscode.TextDocument): CachedParse {
    const key = document.uri.toString();
    const existing = this.entries.get(key);
    if (existing && existing.version === document.version) {
      // Refresh LRU order
      this.entries.delete(key);
      this.entries.set(key, existing);
      return existing;
    }

    const configuredMax = vscode.workspace
      .getConfiguration("mdl", document.uri)
      .get<number>("maxFileSize", DEFAULT_MAX_FILE_SIZE);
    const maxFileSize = Math.max(1024, Math.min(configuredMax, HARD_MAX_FILE_SIZE));

    const text = document.getText();
    const doc = parse(text, { maxFileSize });
    const lineIndex = new LineIndex(text);
    const entry: CachedParse = {
      version: document.version,
      length: text.length,
      doc,
      lineIndex,
    };

    if (existing) {
      this.totalChars -= existing.length;
      this.entries.delete(key);
    }

    // Evict oldest entries to stay within bounded memory
    while (
      this.entries.size > 0 &&
      (this.entries.size >= CACHE_MAX_ENTRIES ||
        this.totalChars + entry.length > CACHE_MAX_TOTAL_CHARS)
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey)!;
      this.totalChars -= oldest.length;
      this.entries.delete(oldestKey);
    }

    this.entries.set(key, entry);
    this.totalChars += entry.length;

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
    const existing = this.entries.get(key);
    if (existing) {
      this.totalChars -= existing.length;
      this.entries.delete(key);
    }
    this.noticedLarge.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.noticedLarge.clear();
    this.totalChars = 0;
  }
}
