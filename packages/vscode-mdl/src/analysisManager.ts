import * as vscode from "vscode";
import {
  AnalysisConfig,
  AnalysisResult,
  analyzeDocument,
  validateConfig,
} from "@mdl-tools/analysis";
import { loadRegistry, MdlRegistry } from "@mdl-tools/registry";
import { DEFAULT_MAX_FILE_SIZE, HARD_MAX_FILE_SIZE } from "@mdl-tools/syntax";
import { CACHE_MAX_ENTRIES, CACHE_MAX_TOTAL_CHARS } from "./cache";

interface CachedAnalysis {
  version: number;
  configKey: string;
  length: number;
  result: AnalysisResult;
}

function toVsSeverity(sev: "error" | "warning" | "info"): vscode.DiagnosticSeverity {
  switch (sev) {
    case "error":
      return vscode.DiagnosticSeverity.Error;
    case "warning":
      return vscode.DiagnosticSeverity.Warning;
    case "info":
      return vscode.DiagnosticSeverity.Information;
  }
}

export class AnalysisManager implements vscode.Disposable {
  private readonly cache = new Map<string, CachedAnalysis>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly collection: vscode.DiagnosticCollection;
  private readonly registry: MdlRegistry;
  private totalChars = 0;

  constructor() {
    this.collection = vscode.languages.createDiagnosticCollection("mdl");
    this.registry = loadRegistry();
  }

  getRegistry(): MdlRegistry {
    return this.registry;
  }

  private readConfig(uri: vscode.Uri): { config: AnalysisConfig; key: string } {
    const cfg = vscode.workspace.getConfiguration("mdl", uri);
    const maxFileSize = Math.max(
      1024,
      Math.min(cfg.get<number>("maxFileSize", DEFAULT_MAX_FILE_SIZE), HARD_MAX_FILE_SIZE)
    );
    const raw = {
      profile: cfg.get<string>("analysis.profile", "historical"),
      rules: cfg.get<Record<string, unknown>>("diagnostics.rules", {}),
      styleRules: cfg.get<Record<string, unknown>>("diagnostics.styleRules", { "MDL-STY-001": "off" }),
      maxFileSize,
    };
    const validated = validateConfig(raw);
    return { config: validated.config, key: JSON.stringify(validated.config) };
  }

  getAnalysis(document: vscode.TextDocument): AnalysisResult {
    const key = document.uri.toString();
    const { config, key: configKey } = this.readConfig(document.uri);
    const existing = this.cache.get(key);
    if (existing && existing.version === document.version && existing.configKey === configKey) {
      this.cache.delete(key);
      this.cache.set(key, existing);
      return existing.result;
    }

    const text = document.getText();
    const result = analyzeDocument(text, config, this.registry);

    if (existing) {
      this.totalChars -= existing.length;
      this.cache.delete(key);
    }
    while (
      this.cache.size > 0 &&
      (this.cache.size >= CACHE_MAX_ENTRIES ||
        this.totalChars + text.length > CACHE_MAX_TOTAL_CHARS)
    ) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey)!;
      this.totalChars -= oldest.length;
      this.cache.delete(oldestKey);
    }

    this.cache.set(key, {
      version: document.version,
      configKey,
      length: text.length,
      result,
    });
    this.totalChars += text.length;
    return result;
  }

  publishDiagnosticsNow(document: vscode.TextDocument): void {
    if (document.languageId !== "mdl") return;
    const expectedVersion = document.version;
    const result = this.getAnalysis(document);
    if (document.version !== expectedVersion) return;

    const diags = result.diagnostics.map((d) => {
      const startPos = document.positionAt(d.start);
      const endPos = document.positionAt(d.end);
      const vd = new vscode.Diagnostic(
        new vscode.Range(startPos, endPos),
        `${d.message} [${d.certainty}]`,
        toVsSeverity(d.severity)
      );
      vd.code = d.code;
      vd.source = "mdl";
      return vd;
    });
    this.collection.set(document.uri, diags);
  }

  scheduleDiagnostics(document: vscode.TextDocument, delayMs = 120): void {
    if (document.languageId !== "mdl") return;
    const key = document.uri.toString();
    const prev = this.timers.get(key);
    if (prev) clearTimeout(prev);
    const handle = setTimeout(() => {
      this.timers.delete(key);
      if (!document.isClosed) {
        this.publishDiagnosticsNow(document);
      }
    }, delayMs);
    this.timers.set(key, handle);
  }

  delete(uri: vscode.Uri): void {
    const key = uri.toString();
    const prev = this.timers.get(key);
    if (prev) {
      clearTimeout(prev);
      this.timers.delete(key);
    }
    const existing = this.cache.get(key);
    if (existing) {
      this.totalChars -= existing.length;
      this.cache.delete(key);
    }
    this.collection.delete(uri);
  }

  refreshAll(): void {
    this.cache.clear();
    this.totalChars = 0;
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.languageId === "mdl") {
        this.publishDiagnosticsNow(doc);
      }
    }
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.cache.clear();
    this.collection.dispose();
  }
}
