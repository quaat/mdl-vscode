import * as path from "node:path";
import {
  AnalysisConfig,
  validatePartialConfig,
} from "@mdl-tools/analysis";
import {
  formatDocument,
  formatRange,
} from "@mdl-tools/formatter";
import { loadRegistry } from "@mdl-tools/registry";
import {
  HARD_MAX_DOCUMENT_SYMBOLS,
  HARD_MAX_SYMBOL_DEPTH,
  SemanticTokenModifier,
  SemanticTokenType,
  WorkspaceIndex,
} from "@mdl-tools/workspace";
import {
  CancellationToken,
  CompletionItem,
  CompletionItemKind,
  createConnection,
  Diagnostic,
  DiagnosticSeverity,
  DocumentHighlight,
  DocumentHighlightKind,
  DocumentSymbol,
  FileChangeType,
  Hover,
  InitializeParams,
  InitializeResult,
  Location,
  MarkupKind,
  PositionEncodingKind,
  ProposedFeatures,
  Range,
  SemanticTokens,
  SemanticTokensBuilder,
  SignatureHelp,
  SymbolInformation,
  SymbolKind,
  TextDocumentSyncKind,
  TextDocuments,
  TextEdit,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { URI } from "vscode-uri";

const SEMANTIC_TOKEN_TYPES: SemanticTokenType[] = [
  "keyword",
  "function",
  "macro",
  "parameter",
  "variable",
  "type",
  "declaration",
];

const SEMANTIC_TOKEN_MODIFIERS: SemanticTokenModifier[] = [
  "definition",
  "declaration",
  "readonly",
  "defaultLibrary",
];

const TOKEN_TYPE_INDEX = new Map<SemanticTokenType, number>(
  SEMANTIC_TOKEN_TYPES.map((t, i) => [t, i])
);
const TOKEN_MOD_BIT = new Map<SemanticTokenModifier, number>(
  SEMANTIC_TOKEN_MODIFIERS.map((m, i) => [m, 1 << i])
);

function uriToKey(uriStr: string): { fsPath: string; isFile: boolean } {
  try {
    const parsed = URI.parse(uriStr);
    if (parsed.scheme === "file" && parsed.fsPath) {
      return { fsPath: parsed.fsPath, isFile: true };
    }
  } catch {
    // Fall back to virtual key
  }
  return { fsPath: `\0virtual:${encodeURIComponent(uriStr)}`, isFile: false };
}

function fsPathToUri(fsPath: string, originalUri?: string): string {
  if (fsPath.startsWith("\0virtual:")) {
    return originalUri ?? decodeURIComponent(fsPath.slice("\0virtual:".length));
  }
  return URI.file(fsPath).toString();
}

function toLspRange(
  doc: { lineIndex: { positionAt: (offset: number) => { line: number; character: number } } },
  start: number,
  end: number
): Range {
  const s = doc.lineIndex.positionAt(start);
  const e = doc.lineIndex.positionAt(end);
  return {
    start: { line: s.line, character: s.character },
    end: { line: e.line, character: e.character },
  };
}

function toLspSeverity(sev: "error" | "warning" | "info"): DiagnosticSeverity {
  switch (sev) {
    case "error":
      return DiagnosticSeverity.Error;
    case "warning":
      return DiagnosticSeverity.Warning;
    default:
      return DiagnosticSeverity.Information;
  }
}

function toCompletionKind(
  kind: "function" | "keyword" | "variable" | "type" | "modifier"
): CompletionItemKind {
  switch (kind) {
    case "function":
      return CompletionItemKind.Function;
    case "keyword":
      return CompletionItemKind.Keyword;
    case "variable":
      return CompletionItemKind.Variable;
    case "type":
      return CompletionItemKind.TypeParameter;
    case "modifier":
      return CompletionItemKind.EnumMember;
  }
}

function toSymbolKind(
  kind: "function" | "macro" | "global" | "type" | "region" | "local"
): SymbolKind {
  switch (kind) {
    case "function":
      return SymbolKind.Function;
    case "macro":
      return SymbolKind.Method;
    case "global":
      return SymbolKind.Variable;
    case "type":
      return SymbolKind.Struct;
    case "region":
      return SymbolKind.Namespace;
    default:
      return SymbolKind.Variable;
  }
}

export function startLanguageServer(): void {
  const connection = createConnection(ProposedFeatures.all);
  const documents = new TextDocuments(TextDocument);
  const registry = loadRegistry();
  const workspace = new WorkspaceIndex(registry);

  const docVersions = new Map<string, number>();
  const dirtyDocs = new Map<string, TextDocument>();
  const pendingAnalysis = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingDiagnostics = new Map<string, ReturnType<typeof setTimeout>>();
  const uriByKey = new Map<string, string>();
  const watchedQueue = new Map<string, FileChangeType>();
  let watchedTimer: ReturnType<typeof setTimeout> | undefined;
  let isShuttingDown = false;
  let hasWorkspaceFolderCapability = false;
  let hasConfigurationCapability = false;
  let initialFolders: string[] = [];
  let defaultFormatSettings: { indentSize?: number; useTabs?: boolean } = {};
  const rootFormatSettings = new Map<string, { indentSize?: number; useTabs?: boolean }>();

  function trackUri(uriStr: string): string {
    const { fsPath } = uriToKey(uriStr);
    uriByKey.set(fsPath, uriStr);
    return fsPath;
  }

  function resolveUriForFsPath(fsPath: string, fallbackUri: string): string {
    return uriByKey.get(fsPath) ?? fsPathToUri(fsPath, fallbackUri);
  }

  function publishDiagnosticsFor(textDoc: TextDocument): void {
    const uri = textDoc.uri;
    const expectedVersion = textDoc.version;
    if (docVersions.get(uri) !== expectedVersion) {
      return; // Superseded before execution
    }
    const key = trackUri(uri);
    const indexed = workspace.getDocument(key);
    if (!indexed) return;

    // Re-check version after synchronous analysis before sending
    if (docVersions.get(uri) !== expectedVersion) {
      return;
    }

    const rawDiags = workspace.getWorkspaceDiagnostics(key);
    const lspDiags: Diagnostic[] = rawDiags.map((d) => ({
      range: toLspRange(indexed.analysis, d.start, d.end),
      severity: toLspSeverity(d.severity),
      code: d.code,
      source: "mdl",
      message: `${d.message} [certainty: ${d.certainty}]`,
    }));

    connection.sendDiagnostics({
      uri,
      version: expectedVersion,
      diagnostics: lspDiags,
    });
  }

  function ensureAnalyzed(textDoc: TextDocument, scheduleDiag = true): string {
    const uri = textDoc.uri;
    const key = trackUri(uri);
    if (dirtyDocs.has(uri)) {
      const timer = pendingAnalysis.get(uri);
      if (timer) {
        clearTimeout(timer);
        pendingAnalysis.delete(uri);
      }
      dirtyDocs.delete(uri);
      workspace.updateOverlay(key, textDoc.getText(), textDoc.version);
      if (scheduleDiag && !isShuttingDown) {
        const existingD = pendingDiagnostics.get(uri);
        if (existingD) clearTimeout(existingD);
        pendingDiagnostics.set(
          uri,
          setTimeout(() => {
            pendingDiagnostics.delete(uri);
            if (!isShuttingDown) publishDiagnosticsFor(textDoc);
          }, 0)
        );
      }
    }
    return key;
  }

  function scheduleAnalysisAndDiagnostics(textDoc: TextDocument, immediate = false): void {
    const uri = textDoc.uri;
    const existingA = pendingAnalysis.get(uri);
    if (existingA) clearTimeout(existingA);
    const existingD = pendingDiagnostics.get(uri);
    if (existingD) clearTimeout(existingD);

    if (immediate) {
      ensureAnalyzed(textDoc, false);
      const timer = setTimeout(() => {
        pendingDiagnostics.delete(uri);
        if (!isShuttingDown) publishDiagnosticsFor(textDoc);
      }, 0);
      pendingDiagnostics.set(uri, timer);
      return;
    }

    dirtyDocs.set(uri, textDoc);
    const timer = setTimeout(() => {
      pendingAnalysis.delete(uri);
      if (isShuttingDown) return;
      ensureAnalyzed(textDoc);
      publishDiagnosticsFor(textDoc);
    }, 75);
    pendingAnalysis.set(uri, timer);
  }

  function reanalyzeOpenDocuments(onlyPaths?: Iterable<string>): void {
    const targetSet = onlyPaths ? new Set(onlyPaths) : undefined;
    for (const doc of documents.all()) {
      const key = trackUri(doc.uri);
      if (targetSet && !targetSet.has(key)) continue;
      dirtyDocs.delete(doc.uri);
      const t = pendingAnalysis.get(doc.uri);
      if (t) {
        clearTimeout(t);
        pendingAnalysis.delete(doc.uri);
      }
      workspace.openOverlay(key, doc.getText(), doc.version);
      publishDiagnosticsFor(doc);
    }
  }

  function publishRootConfigDiagnostics(rootPath: string): void {
    const errors = workspace.getRootConfigErrors(rootPath);
    const cfgUri = URI.file(path.join(rootPath, "mdl.project.json")).toString();
    if (errors.length === 0) {
      connection.sendDiagnostics({ uri: cfgUri, diagnostics: [] });
      return;
    }
    connection.sendDiagnostics({
      uri: cfgUri,
      diagnostics: errors.map((msg) => ({
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
        severity: DiagnosticSeverity.Warning,
        code: "MDL-WSP-003",
        source: "mdl",
        message: `${msg} [certainty: proven]`,
      })),
    });
  }

  function extractPartialSettings(cfg: Record<string, unknown>): Partial<AnalysisConfig> {
    const analysisSection = cfg.analysis as Record<string, unknown> | undefined;
    const diagSection = cfg.diagnostics as Record<string, unknown> | undefined;
    const raw: Record<string, unknown> = {};
    if (analysisSection && analysisSection.profile !== undefined) {
      raw.profile = analysisSection.profile;
    } else if (cfg.profile !== undefined) {
      raw.profile = cfg.profile;
    }
    if (diagSection?.rules !== undefined) {
      raw.rules = diagSection.rules;
    } else if (cfg.rules !== undefined) {
      raw.rules = cfg.rules;
    }
    if (diagSection?.styleRules !== undefined) {
      raw.styleRules = diagSection.styleRules;
    } else if (cfg.styleRules !== undefined) {
      raw.styleRules = cfg.styleRules;
    }
    if (cfg.maxFileSize !== undefined) {
      raw.maxFileSize = cfg.maxFileSize;
    }
    const validated = validatePartialConfig(raw);
    if (!validated.valid) {
      connection.console.warn(`MDL configuration warning: ${validated.errors.join("; ")}`);
    }
    return validated.config;
  }

  function applyMdlSettings(cfg: Record<string, unknown>, rootPath?: string): void {
    const partial = extractPartialSettings(cfg);
    if (rootPath) {
      workspace.setRootEditorSettings(rootPath, partial);
    } else {
      workspace.setEditorSettings(partial);
    }
    if (cfg.format && typeof cfg.format === "object" && !Array.isArray(cfg.format)) {
      const fmt = cfg.format as Record<string, unknown>;
      const parsedFmt: { indentSize?: number; useTabs?: boolean } = {};
      if (typeof fmt.indentSize === "number" && Number.isInteger(fmt.indentSize) && fmt.indentSize >= 1 && fmt.indentSize <= 8) {
        parsedFmt.indentSize = fmt.indentSize;
      }
      if (typeof fmt.useTabs === "boolean") {
        parsedFmt.useTabs = fmt.useTabs;
      }
      if (rootPath) {
        rootFormatSettings.set(rootPath, parsedFmt);
      } else {
        defaultFormatSettings = parsedFmt;
      }
    } else if (rootPath) {
      rootFormatSettings.delete(rootPath);
    } else {
      defaultFormatSettings = {};
    }
  }

  async function refreshConfigFromClient(): Promise<void> {
    if (!hasConfigurationCapability) return;
    try {
      const roots = workspace.getRoots();
      const items = [
        { section: "mdl" },
        ...roots.map((r) => ({ scopeUri: URI.file(r).toString(), section: "mdl" })),
      ];
      const results = (await connection.workspace.getConfiguration(items)) as Array<
        Record<string, unknown> | null | undefined
      >;
      if (Array.isArray(results)) {
        const unscoped = results[0];
        if (unscoped && typeof unscoped === "object") {
          applyMdlSettings(unscoped);
        }
        for (let i = 0; i < roots.length; i++) {
          const rCfg = results[i + 1];
          if (rCfg && typeof rCfg === "object") {
            applyMdlSettings(rCfg, roots[i]);
          }
        }
      }
      reanalyzeOpenDocuments();
    } catch {
      // Ignore configuration fetch failures
    }
  }

  connection.onInitialize((params: InitializeParams): InitializeResult => {
    hasWorkspaceFolderCapability = Boolean(params.capabilities.workspace?.workspaceFolders);
    hasConfigurationCapability = Boolean(params.capabilities.workspace?.configuration);

    initialFolders = [];
    if (params.workspaceFolders) {
      for (const wf of params.workspaceFolders) {
        const { fsPath, isFile } = uriToKey(wf.uri);
        if (isFile) initialFolders.push(fsPath);
      }
    } else if (params.rootUri) {
      const { fsPath, isFile } = uriToKey(params.rootUri);
      if (isFile) initialFolders.push(fsPath);
    }

    return {
      capabilities: {
        positionEncoding: PositionEncodingKind.UTF16,
        textDocumentSync: TextDocumentSyncKind.Incremental,
        hoverProvider: true,
        completionProvider: {
          resolveProvider: false,
          triggerCharacters: [".", ",", "<", "#", '"'],
        },
        signatureHelpProvider: {
          triggerCharacters: [" ", "\t"],
        },
        documentSymbolProvider: true,
        workspaceSymbolProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        documentHighlightProvider: true,
        documentFormattingProvider: true,
        documentRangeFormattingProvider: true,
        semanticTokensProvider: {
          legend: {
            tokenTypes: SEMANTIC_TOKEN_TYPES,
            tokenModifiers: SEMANTIC_TOKEN_MODIFIERS,
          },
          full: true,
        },
        executeCommandProvider: {
          commands: ["mdl.inspectCandidates"],
        },
        workspace: hasWorkspaceFolderCapability
          ? {
              workspaceFolders: {
                supported: true,
                changeNotifications: true,
              },
            }
          : undefined,
      },
    };
  });

  connection.onInitialized(() => {
    // Yield to event loop so initialize response is flushed immediately, then index roots asynchronously
    setImmediate(async () => {
      for (const folder of initialFolders) {
        if (isShuttingDown) return;
        try {
          workspace.addRoot(folder);
          await workspace.indexRootAsync(folder, () => isShuttingDown);
          if (!isShuttingDown) publishRootConfigDiagnostics(folder);
        } catch {
          // Ignore invalid root
        }
      }
      if (!isShuttingDown) {
        void refreshConfigFromClient();
      }
    });

    if (hasWorkspaceFolderCapability) {
      connection.workspace.onDidChangeWorkspaceFolders(async (ev) => {
        for (const rem of ev.removed) {
          const { fsPath, isFile } = uriToKey(rem.uri);
          if (isFile) {
            workspace.removeRoot(fsPath);
            rootFormatSettings.delete(fsPath);
            connection.sendDiagnostics({
              uri: URI.file(path.join(fsPath, "mdl.project.json")).toString(),
              diagnostics: [],
            });
          }
        }
        for (const add of ev.added) {
          if (isShuttingDown) return;
          const { fsPath, isFile } = uriToKey(add.uri);
          if (isFile) {
            try {
              workspace.addRoot(fsPath);
              await workspace.indexRootAsync(fsPath, () => isShuttingDown);
              if (!isShuttingDown) publishRootConfigDiagnostics(fsPath);
            } catch {
              // Ignore invalid root
            }
          }
        }
        if (!isShuttingDown) {
          void refreshConfigFromClient();
        }
      });
    }
  });

  connection.onDidChangeConfiguration((change) => {
    const settings = change.settings as { mdl?: Record<string, unknown> } | undefined;
    if (settings?.mdl) {
      applyMdlSettings(settings.mdl);
      reanalyzeOpenDocuments();
    } else {
      void refreshConfigFromClient();
    }
  });

  function flushWatchedFiles(): void {
    if (isShuttingDown || watchedQueue.size === 0) return;
    const batch = [...watchedQueue.entries()];
    watchedQueue.clear();
    const affectedKeys = new Set<string>();
    for (const [uriStr, changeType] of batch) {
      const { fsPath, isFile } = uriToKey(uriStr);
      if (!isFile) continue;
      if (path.basename(fsPath) === "mdl.project.json") {
        const dir = path.dirname(fsPath);
        const rel = workspace.reloadRootConfig(dir);
        if (rel.reloaded) {
          publishRootConfigDiagnostics(dir);
          for (const ov of rel.affectedOverlays) affectedKeys.add(ov);
        }
      } else if (changeType === FileChangeType.Deleted) {
        for (const ov of workspace.getAffectedOpenFiles(fsPath)) affectedKeys.add(ov);
        workspace.removeFile(fsPath);
      } else {
        workspace.upsertDiskFile(fsPath);
        for (const ov of workspace.getAffectedOpenFiles(fsPath)) affectedKeys.add(ov);
      }
    }
    if (affectedKeys.size > 0) {
      reanalyzeOpenDocuments(affectedKeys);
    }
  }

  connection.onDidChangeWatchedFiles((params) => {
    for (const ch of params.changes) {
      watchedQueue.set(ch.uri, ch.type);
    }
    if (watchedTimer) clearTimeout(watchedTimer);
    watchedTimer = setTimeout(() => {
      watchedTimer = undefined;
      flushWatchedFiles();
    }, 50);
  });

  documents.onDidOpen((e) => {
    docVersions.set(e.document.uri, e.document.version);
    const key = trackUri(e.document.uri);
    workspace.openOverlay(key, e.document.getText(), e.document.version);
    scheduleAnalysisAndDiagnostics(e.document, true);
  });

  documents.onDidChangeContent((e) => {
    docVersions.set(e.document.uri, e.document.version);
    scheduleAnalysisAndDiagnostics(e.document, false);
  });

  documents.onDidSave((e) => {
    scheduleAnalysisAndDiagnostics(e.document, true);
  });

  documents.onDidClose((e) => {
    const dTimer = pendingDiagnostics.get(e.document.uri);
    if (dTimer) {
      clearTimeout(dTimer);
      pendingDiagnostics.delete(e.document.uri);
    }
    const aTimer = pendingAnalysis.get(e.document.uri);
    if (aTimer) {
      clearTimeout(aTimer);
      pendingAnalysis.delete(e.document.uri);
    }
    dirtyDocs.delete(e.document.uri);
    docVersions.delete(e.document.uri);
    const key = trackUri(e.document.uri);
    workspace.closeOverlay(key);
    if (!workspace.getDocument(key)) {
      uriByKey.delete(key);
    }
    connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
  });

  connection.onShutdown(() => {
    isShuttingDown = true;
    for (const t of pendingDiagnostics.values()) clearTimeout(t);
    for (const t of pendingAnalysis.values()) clearTimeout(t);
    if (watchedTimer) clearTimeout(watchedTimer);
    pendingDiagnostics.clear();
    pendingAnalysis.clear();
    watchedQueue.clear();
    dirtyDocs.clear();
    docVersions.clear();
    uriByKey.clear();
  });

  connection.onHover((params, token: CancellationToken): Hover | null => {
    try {
      if (token.isCancellationRequested) return null;
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return null;
      const key = ensureAnalyzed(doc);
      const indexed = workspace.getDocument(key);
      if (!indexed) return null;
      const offset = doc.offsetAt(params.position);
      const hover = workspace.getHover(key, offset);
      if (!hover) return null;
      return {
        contents: { kind: MarkupKind.Markdown, value: hover.markdown },
        range: toLspRange(indexed.analysis, hover.start, hover.end),
      };
    } catch {
      return null;
    }
  });

  connection.onCompletion((params, token: CancellationToken): CompletionItem[] => {
    try {
      if (token.isCancellationRequested) return [];
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return [];
      const key = ensureAnalyzed(doc);
      const indexed = workspace.getDocument(key);
      if (!indexed) return [];
      const offset = doc.offsetAt(params.position);
      const items = workspace.getCompletions(key, offset);
      return items.map((item, idx) => ({
        label: item.label,
        kind: toCompletionKind(item.kind),
        detail: item.detail,
        documentation: item.documentation,
        sortText: String(idx).padStart(5, "0"),
        textEdit: TextEdit.replace(
          toLspRange(indexed.analysis, item.replaceStart, item.replaceEnd),
          item.label
        ),
      }));
    } catch {
      return [];
    }
  });

  connection.onSignatureHelp((params, token: CancellationToken): SignatureHelp | null => {
    try {
      if (token.isCancellationRequested) return null;
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return null;
      const key = ensureAnalyzed(doc);
      const offset = doc.offsetAt(params.position);
      const sig = workspace.getSignatureHelp(key, offset);
      if (!sig) return null;
      return {
        signatures: [
          {
            label: sig.label,
            documentation: sig.documentation,
            parameters: sig.parameters,
          },
        ],
        activeSignature: 0,
        activeParameter: sig.activeParameter,
      };
    } catch {
      return null;
    }
  });

  connection.onDocumentSymbol((params, token: CancellationToken): DocumentSymbol[] => {
    try {
      if (token.isCancellationRequested) return [];
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return [];
      const key = ensureAnalyzed(doc);
      const indexed = workspace.getDocument(key);
      if (!indexed) return [];
      const syms = workspace.getDocumentSymbols(key);
      type SrcNode = ReturnType<WorkspaceIndex["getDocumentSymbols"]>[number];
      const out: DocumentSymbol[] = [];
      let count = 0;
      const stack: Array<{ src: SrcNode; target: DocumentSymbol[]; depth: number }> = [];
      for (let i = syms.length - 1; i >= 0; i--) {
        stack.push({ src: syms[i], target: out, depth: 0 });
      }
      while (stack.length > 0 && count < HARD_MAX_DOCUMENT_SYMBOLS) {
        const { src, target, depth } = stack.pop()!;
        const children: DocumentSymbol[] = [];
        target.push({
          name: src.name,
          detail: src.detail,
          kind: toSymbolKind(src.kind),
          range: toLspRange(indexed.analysis, src.start, src.end),
          selectionRange: toLspRange(indexed.analysis, src.selectionStart, src.selectionEnd),
          children,
        });
        count += 1;
        if (depth < HARD_MAX_SYMBOL_DEPTH) {
          for (let i = src.children.length - 1; i >= 0; i--) {
            stack.push({ src: src.children[i], target: children, depth: depth + 1 });
          }
        }
      }
      return out;
    } catch {
      return [];
    }
  });

  connection.onWorkspaceSymbol((params, token: CancellationToken): SymbolInformation[] => {
    try {
      if (token.isCancellationRequested) return [];
      const matches = workspace.searchWorkspaceSymbols(params.query ?? "");
      const out: SymbolInformation[] = [];
      for (const m of matches) {
        const targetDoc = workspace.getDocument(m.filePath);
        if (!targetDoc) continue;
        out.push({
          name: m.rawSpelling,
          kind: toSymbolKind(m.kind),
          location: {
            uri: resolveUriForFsPath(m.filePath, ""),
            range: toLspRange(targetDoc.analysis, m.start, m.end),
          },
        });
      }
      return out;
    } catch {
      return [];
    }
  });

  connection.onDefinition((params, token: CancellationToken): Location[] => {
    try {
      if (token.isCancellationRequested) return [];
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return [];
      const key = ensureAnalyzed(doc);
      const offset = doc.offsetAt(params.position);
      const res = workspace.findDefinitions(key, offset);
      const locs: Location[] = [];
      for (const c of res.candidates) {
        const targetDoc = workspace.getDocument(c.filePath);
        if (!targetDoc) continue;
        locs.push({
          uri: resolveUriForFsPath(c.filePath, doc.uri),
          range: toLspRange(targetDoc.analysis, c.start, c.end),
        });
      }
      return locs;
    } catch {
      return [];
    }
  });

  connection.onReferences((params, token: CancellationToken): Location[] => {
    try {
      if (token.isCancellationRequested) return [];
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return [];
      const key = ensureAnalyzed(doc);
      const offset = doc.offsetAt(params.position);
      const res = workspace.findReferences(key, offset, params.context.includeDeclaration);
      const locs: Location[] = [];
      for (const r of res.references) {
        const targetDoc = workspace.getDocument(r.filePath);
        if (!targetDoc) continue;
        locs.push({
          uri: resolveUriForFsPath(r.filePath, doc.uri),
          range: toLspRange(targetDoc.analysis, r.start, r.end),
        });
      }
      return locs;
    } catch {
      return [];
    }
  });

  connection.onDocumentHighlight((params, token: CancellationToken): DocumentHighlight[] => {
    try {
      if (token.isCancellationRequested) return [];
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return [];
      const key = ensureAnalyzed(doc);
      const indexed = workspace.getDocument(key);
      if (!indexed) return [];
      const offset = doc.offsetAt(params.position);
      const highlights = workspace.findDocumentHighlights(key, offset);
      return highlights.map((h) => ({
        range: toLspRange(indexed.analysis, h.start, h.end),
        kind:
          h.kind === "write"
            ? DocumentHighlightKind.Write
            : h.kind === "read"
            ? DocumentHighlightKind.Read
            : DocumentHighlightKind.Text,
      }));
    } catch {
      return [];
    }
  });

  connection.languages.semanticTokens.on((params, token: CancellationToken): SemanticTokens => {
    const builder = new SemanticTokensBuilder();
    try {
      if (token.isCancellationRequested) return builder.build();
      const doc = documents.get(params.textDocument.uri);
      const key = doc ? ensureAnalyzed(doc) : trackUri(params.textDocument.uri);
      const entries = workspace.getSemanticTokens(key);
      for (const e of entries) {
        const typeIdx = TOKEN_TYPE_INDEX.get(e.tokenType);
        if (typeIdx === undefined) continue;
        let modMask = 0;
        for (const m of e.modifiers) {
          modMask |= TOKEN_MOD_BIT.get(m) ?? 0;
        }
        builder.push(e.line, e.startChar, e.length, typeIdx, modMask);
      }
    } catch {
      // Return empty semantic tokens on error
    }
    return builder.build();
  });

  function resolveFormatOptions(
    uri: string,
    lspOptions: { tabSize?: number; insertSpaces?: boolean }
  ): { indentSize: number; useTabs: boolean; maxFileSize?: number; profile?: "historical" | "mdl-racket" } {
    const { fsPath, isFile } = uriToKey(uri);
    const proj = isFile ? workspace.getProjectConfigForFile(fsPath) : undefined;
    let editorFmt = defaultFormatSettings;
    if (isFile) {
      if (proj && rootFormatSettings.has(proj.rootPath)) {
        editorFmt = rootFormatSettings.get(proj.rootPath)!;
      } else {
        let bestLen = -1;
        for (const [root, rootFmt] of rootFormatSettings.entries()) {
          if ((fsPath === root || fsPath.startsWith(root + path.sep)) && root.length > bestLen) {
            bestLen = root.length;
            editorFmt = rootFmt;
          }
        }
      }
    }
    const tabSize =
      typeof lspOptions.tabSize === "number" &&
      Number.isInteger(lspOptions.tabSize) &&
      lspOptions.tabSize >= 1 &&
      lspOptions.tabSize <= 8
        ? lspOptions.tabSize
        : 2;
    const projFmt = proj?.config.format;
    return {
      indentSize: editorFmt.indentSize ?? projFmt?.indentSize ?? tabSize,
      useTabs: editorFmt.useTabs ?? projFmt?.useTabs ?? (lspOptions.insertSpaces === false),
      maxFileSize: proj?.config.limits.maxFileSize,
      profile: proj?.config.profile,
    };
  }

  connection.onDocumentFormatting((params, token: CancellationToken): TextEdit[] => {
    try {
      if (token.isCancellationRequested) return [];
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return [];
      const opts = resolveFormatOptions(doc.uri, params.options);
      const res = formatDocument(doc.getText(), opts);
      if (res.status !== "formatted" || !res.changed) return [];
      return res.edits.map((e) => ({
        range: Range.create(doc.positionAt(e.start), doc.positionAt(e.end)),
        newText: e.newText,
      }));
    } catch {
      return [];
    }
  });

  connection.onDocumentRangeFormatting((params, token: CancellationToken): TextEdit[] => {
    try {
      if (token.isCancellationRequested) return [];
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return [];
      const opts = resolveFormatOptions(doc.uri, params.options);
      const startOffset = doc.offsetAt(params.range.start);
      const endOffset = doc.offsetAt(params.range.end);
      const res = formatRange(doc.getText(), startOffset, endOffset, opts);
      if (res.status !== "formatted" || !res.changed) return [];
      return res.edits.map((e) => ({
        range: Range.create(doc.positionAt(e.start), doc.positionAt(e.end)),
        newText: e.newText,
      }));
    } catch {
      return [];
    }
  });

  connection.onExecuteCommand((params, token: CancellationToken) => {
    if (token.isCancellationRequested) return null;
    if (params.command === "mdl.inspectCandidates") {
      const arg = (params.arguments?.[0] ?? {}) as {
        uri?: string;
        position?: { line: number; character: number };
        includeDeclaration?: boolean;
      };
      if (!arg.uri || !arg.position) return null;
      const doc = documents.get(arg.uri);
      if (!doc) return null;
      const key = ensureAnalyzed(doc);
      const offset = doc.offsetAt(arg.position);
      const definitions = workspace.findDefinitions(key, offset);
      const references = workspace.findReferences(key, offset, arg.includeDeclaration ?? true);
      return {
        definitions: {
          ...definitions,
          candidates: definitions.candidates.map((c) => ({
            ...c,
            uri: resolveUriForFsPath(c.filePath, doc.uri),
          })),
        },
        references: {
          ...references,
          references: references.references.map((r) => ({
            ...r,
            uri: resolveUriForFsPath(r.filePath, doc.uri),
          })),
        },
      };
    }
    return null;
  });

  documents.listen(connection);
  connection.listen();
}

if (require.main === module) {
  startLanguageServer();
}
