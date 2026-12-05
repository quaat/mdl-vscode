import * as fs from "node:fs";
import * as path from "node:path";
import {
  AnalysisConfig,
  AnalysisDiagnostic,
  AnalysisResult,
  analyzeDocument,
  AtomOccurrence,
  atomIdentityKey,
  BindingRegion,
  DEFAULT_ANALYSIS_CONFIG,
  getCompletions as getLocalCompletions,
  getHover as getLocalHover,
  getSignatureHelp as getLocalSignatureHelp,
  ParamDetail,
  SymbolDef,
} from "@mdl-tools/analysis";
import { getSubroutine, getType, loadRegistry, MdlRegistry } from "@mdl-tools/registry";
import { DEFAULT_MAX_FILE_SIZE, HARD_MAX_FILE_SIZE, Token } from "@mdl-tools/syntax";
import { FloadEdge, HARD_MAX_DEPENDENCY_DEPTH, resolveFloadEdge, traverseDependencies } from "./fload";
import {
  admitWorkspaceDiskFile,
  canonicalizeRootPath,
  checkPathWithinRoot,
  HARD_MAX_DEFINITIONS,
  HARD_MAX_DIR_ENTRIES,
  HARD_MAX_DOCUMENT_SYMBOLS,
  HARD_MAX_REFERENCES,
  HARD_MAX_SEMANTIC_TOKENS,
  HARD_MAX_SYMBOL_DEPTH,
  HARD_MAX_TRAVERSAL_DEPTH,
  isEligibleRelPath,
  isInsideRoot,
  isVirtualPath,
  readBoundedRegularFileWithinRoot,
  readProjectConfigFile,
} from "./fsPolicy";
import { compileGlob } from "./glob";
import {
  DEFAULT_PROJECT_CONFIG,
  MdlProjectConfig,
  mergeAnalysisConfig,
} from "./projectConfig";

export const HARD_MAX_WORKSPACE_FILES = 2_000;
export const HARD_MAX_WORKSPACE_BYTES = 64 * 1024 * 1024;
export const HARD_MAX_INDEX_SYMBOLS = 200_000;
export const HARD_MAX_COMPLETION_RESULTS = 200;

export interface DocumentSymbolNode {
  name: string;
  detail?: string;
  kind: "function" | "macro" | "global" | "type" | "region";
  start: number;
  end: number;
  selectionStart: number;
  selectionEnd: number;
  children: DocumentSymbolNode[];
}

export interface WorkspaceSymbolResult {
  name: string;
  rawSpelling: string;
  kind: SymbolDef["kind"];
  filePath: string;
  start: number;
  end: number;
  certainty: SymbolDef["certainty"];
}

export interface DefinitionCandidate {
  filePath: string;
  start: number;
  end: number;
  kind: SymbolDef["kind"];
  name: string;
  rawSpelling: string;
  certainty: "proven" | "likely" | "unknown";
  reason: string;
}

export interface DefinitionResult {
  candidates: DefinitionCandidate[];
  ambiguous: boolean;
  note?: string;
}

export interface ReferenceCandidate {
  filePath: string;
  start: number;
  end: number;
  matchKind: "exact-binding" | "apparent-name";
  role: AtomOccurrence["role"];
  certainty: "proven" | "likely" | "unknown";
}

export interface ReferencesResult {
  references: ReferenceCandidate[];
  hasDynamicCaveat: boolean;
}

export interface DocumentHighlightCandidate {
  start: number;
  end: number;
  kind: "write" | "read" | "text";
}

export interface WorkspaceCompletionCandidate {
  label: string;
  kind: "function" | "keyword" | "variable" | "type" | "modifier";
  detail?: string;
  documentation?: string;
  replaceStart: number;
  replaceEnd: number;
  sortScore: number;
}

export type SemanticTokenType =
  | "keyword"
  | "function"
  | "macro"
  | "parameter"
  | "variable"
  | "type"
  | "declaration";

export type SemanticTokenModifier = "definition" | "declaration" | "readonly" | "defaultLibrary";

export interface SemanticTokenEntry {
  line: number;
  startChar: number;
  length: number;
  tokenType: SemanticTokenType;
  modifiers: SemanticTokenModifier[];
}

interface IndexedDocument {
  filePath: string;
  rootPath?: string;
  text: string;
  byteLength: number;
  version?: number;
  isOverlay: boolean;
  analysis: AnalysisResult;
  floadEdges: FloadEdge[];
}

interface RootEntry {
  rootPath: string;
  rawRootPath: string;
  projectConfig: MdlProjectConfig;
  configErrors: string[];
  partialIndex: boolean;
  partialReasons: string[];
  scanGeneration: number;
}

const FSUBR_KEYWORDS = new Set([
  "AND",
  "BIND",
  "COND",
  "DEFMAC",
  "DEFINE",
  "FUNCTION",
  "GDECL",
  "OR",
  "PROG",
  "QUOTE",
  "REPEAT",
  "STACKFORM",
  "UNWIND",
]);

function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-.!<>|])/g, "\\$1");
}

function tokenAt(tokens: Token[], offset: number): Token | undefined {
  let lo = 0;
  let hi = tokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const tok = tokens[mid];
    if (offset < tok.start) {
      hi = mid - 1;
    } else if (offset >= tok.end) {
      lo = mid + 1;
    } else {
      return tok;
    }
  }
  return undefined;
}

export class WorkspaceIndex {
  private readonly registry: MdlRegistry;
  private editorSettings: Partial<AnalysisConfig> = {};
  private readonly rootEditorSettings = new Map<string, Partial<AnalysisConfig>>();
  private cliOverrides: Partial<AnalysisConfig> = {};
  private readonly roots = new Map<string, RootEntry>();
  private readonly docs = new Map<string, IndexedDocument>();
  private readonly reverseFloadDeps = new Map<string, Set<string>>();
  private readonly unresolvedFloadDocs = new Set<string>();
  private reanalyzedCount = 0;
  private nextScanGeneration = 1;

  constructor(registry: MdlRegistry = loadRegistry()) {
    this.registry = registry;
  }

  public setEditorSettings(settings: Partial<AnalysisConfig>): void {
    this.editorSettings = settings;
  }

  public setRootEditorSettings(rootPath: string, settings: Partial<AnalysisConfig>): void {
    const root = this.findRegisteredRoot(rootPath);
    if (root) {
      this.rootEditorSettings.set(root.rootPath, settings);
    }
  }

  public setCliOverrides(overrides: Partial<AnalysisConfig>): void {
    this.cliOverrides = overrides;
  }

  private findRegisteredRoot(rootPath: string): RootEntry | undefined {
    const canonical = canonicalizeRootPath(rootPath);
    if (canonical && this.roots.has(canonical)) {
      return this.roots.get(canonical);
    }
    const resolved = path.resolve(rootPath);
    for (const entry of this.roots.values()) {
      if (entry.rawRootPath === resolved || entry.rootPath === resolved) {
        return entry;
      }
    }
    return undefined;
  }

  public addRoot(rootPath: string, projectConfig?: MdlProjectConfig): void {
    const canonical = canonicalizeRootPath(rootPath);
    if (!canonical) {
      throw new Error(`Workspace root does not exist or is not a directory: ${rootPath}`);
    }
    const rawRootPath = path.resolve(rootPath);
    let cfg = projectConfig;
    let configErrors: string[] = [];
    if (!cfg) {
      const res = readProjectConfigFile(canonical, DEFAULT_PROJECT_CONFIG);
      cfg = res.config;
      configErrors = res.valid ? [] : res.errors;
    }
    this.roots.set(canonical, {
      rootPath: canonical,
      rawRootPath,
      projectConfig: cfg,
      configErrors,
      partialIndex: false,
      partialReasons: [],
      scanGeneration: this.nextScanGeneration++,
    });
  }

  /**
   * Reloads mdl.project.json ONLY if `rootPath` is already a registered workspace root.
   * Nested mdl.project.json files never create new authorized roots.
   */
  public reloadRootConfig(rootPath: string): {
    reloaded: boolean;
    configErrors: string[];
    affectedOverlays: string[];
  } {
    const root = this.findRegisteredRoot(rootPath);
    if (!root) {
      return { reloaded: false, configErrors: [], affectedOverlays: [] };
    }
    const res = readProjectConfigFile(root.rootPath, DEFAULT_PROJECT_CONFIG);
    root.projectConfig = res.config;
    root.configErrors = res.valid ? [] : res.errors;
    root.scanGeneration = this.nextScanGeneration++;
    this.indexRoot(root.rootPath);

    const affectedOverlays: string[] = [];
    for (const doc of this.docs.values()) {
      if (doc.rootPath === root.rootPath && doc.isOverlay) {
        affectedOverlays.push(doc.filePath);
      }
    }
    return { reloaded: true, configErrors: root.configErrors, affectedOverlays };
  }

  public removeRoot(rootPath: string): void {
    const root = this.findRegisteredRoot(rootPath);
    if (!root) return;
    const norm = root.rootPath;
    root.scanGeneration += 1;
    this.roots.delete(norm);
    this.rootEditorSettings.delete(norm);
    for (const [filePath, doc] of [...this.docs.entries()]) {
      if (doc.rootPath === norm && !doc.isOverlay) {
        this.deleteDocument(filePath);
      } else if (doc.rootPath === norm) {
        doc.rootPath = undefined;
        doc.floadEdges = [];
        this.updateReverseDeps(doc);
      }
    }
  }

  public getRoots(): string[] {
    return [...this.roots.keys()];
  }

  public getRootConfigErrors(rootPath: string): string[] {
    return this.findRegisteredRoot(rootPath)?.configErrors ?? [];
  }

  public getProjectConfigForFile(
    filePath: string
  ): { rootPath: string; config: MdlProjectConfig } | undefined {
    const root = this.findRootForFile(filePath);
    if (!root) return undefined;
    return { rootPath: root.rootPath, config: root.projectConfig };
  }

  private findRootForFile(filePath: string): RootEntry | undefined {
    if (isVirtualPath(filePath) || filePath.includes("\0")) return undefined;
    const resolved = path.resolve(filePath);
    let best: RootEntry | undefined;
    for (const root of this.roots.values()) {
      if (isInsideRoot(root.rootPath, resolved) || isInsideRoot(root.rawRootPath, resolved)) {
        if (!best || root.rootPath.length > best.rootPath.length) {
          best = root;
        }
      }
    }
    return best;
  }

  private resolveKey(filePath: string): { key: string; root?: RootEntry; admittedPath: boolean } {
    if (isVirtualPath(filePath)) {
      return { key: filePath, root: undefined, admittedPath: false };
    }
    const root = this.findRootForFile(filePath);
    if (!root) {
      return { key: path.resolve(filePath), root: undefined, admittedPath: false };
    }
    const check = checkPathWithinRoot(root.rootPath, filePath, root.rawRootPath);
    if (check.ok) {
      return { key: check.canonicalPath, root, admittedPath: true };
    }
    return { key: path.resolve(filePath), root, admittedPath: false };
  }

  private effectiveConfigForRoot(root?: RootEntry): AnalysisConfig {
    const proj = root ? root.projectConfig : DEFAULT_PROJECT_CONFIG;
    const ed = root
      ? this.rootEditorSettings.get(root.rootPath) ?? this.editorSettings
      : this.editorSettings;
    return mergeAnalysisConfig(proj, ed, this.cliOverrides);
  }

  private clearReverseDepsFor(sourceFile: string): void {
    this.unresolvedFloadDocs.delete(sourceFile);
    for (const [target, sources] of this.reverseFloadDeps.entries()) {
      sources.delete(sourceFile);
      if (sources.size === 0) {
        this.reverseFloadDeps.delete(target);
      }
    }
  }

  private updateReverseDeps(doc: IndexedDocument): void {
    this.clearReverseDepsFor(doc.filePath);
    for (const edge of doc.floadEdges) {
      if ((edge.status === "resolved" || edge.status === "conditional") && edge.targetPath) {
        let set = this.reverseFloadDeps.get(edge.targetPath);
        if (!set) {
          set = new Set<string>();
          this.reverseFloadDeps.set(edge.targetPath, set);
        }
        set.add(doc.filePath);
      } else if (edge.status === "missing" || edge.status === "ambiguous") {
        this.unresolvedFloadDocs.add(doc.filePath);
      }
    }
  }

  private deleteDocument(key: string): void {
    this.docs.delete(key);
    this.clearReverseDepsFor(key);
  }

  public getAffectedOpenFiles(changedFilePath: string): string[] {
    const { key, root } = this.resolveKey(changedFilePath);
    const affected = new Set<string>();
    const direct = this.docs.get(key);
    if (direct?.isOverlay) {
      affected.add(direct.filePath);
    }
    const dependents = this.reverseFloadDeps.get(key);
    if (dependents) {
      for (const src of dependents) {
        const doc = this.docs.get(src);
        if (doc?.isOverlay) affected.add(src);
      }
    }
    for (const src of this.unresolvedFloadDocs) {
      const doc = this.docs.get(src);
      if (doc?.isOverlay && (!root || doc.rootPath === root.rootPath)) {
        affected.add(src);
      }
    }
    return [...affected];
  }

  private analyzeAndStore(
    key: string,
    root: RootEntry | undefined,
    text: string,
    isOverlay: boolean,
    version?: number
  ): IndexedDocument {
    const cfg = this.effectiveConfigForRoot(root);
    const analysis = analyzeDocument(text, cfg, this.registry);
    this.reanalyzedCount += 1;

    const floadEdges: FloadEdge[] = root
      ? analysis.documentIndex.floadCalls.map((call) =>
          resolveFloadEdge(
            key,
            call,
            root.rootPath,
            root.projectConfig.sourceRoots,
            root.projectConfig.pathMappings
          )
        )
      : [];

    const doc: IndexedDocument = {
      filePath: key,
      rootPath: root?.rootPath,
      text: analysis.doc.tooLarge ? "" : text,
      byteLength: analysis.doc.tooLarge ? 0 : Buffer.byteLength(text, "utf8"),
      version,
      isOverlay,
      analysis,
      floadEdges,
    };
    this.docs.set(key, doc);
    this.updateReverseDeps(doc);
    return doc;
  }

  private rootUsageStats(rootPath: string, excludeKey?: string): {
    files: number;
    bytes: number;
    symbols: number;
  } {
    let files = 0;
    let bytes = 0;
    let symbols = 0;
    for (const doc of this.docs.values()) {
      if (doc.filePath === excludeKey) continue;
      symbols += doc.analysis.symbols.length;
      if (doc.rootPath === rootPath) {
        files += 1;
        bytes += doc.byteLength;
      }
    }
    return { files, bytes, symbols };
  }

  private checkRootResourceBudget(
    root: RootEntry,
    candidateKey: string,
    candidateBytes: number,
    candidateSymbols = 0
  ): string | undefined {
    const cfg = root.projectConfig;
    const maxFiles = Math.min(cfg.limits.maxFiles ?? HARD_MAX_WORKSPACE_FILES, HARD_MAX_WORKSPACE_FILES);
    const maxTotalBytes = Math.min(
      cfg.limits.maxTotalBytes ?? HARD_MAX_WORKSPACE_BYTES,
      HARD_MAX_WORKSPACE_BYTES
    );
    const usage = this.rootUsageStats(root.rootPath, candidateKey);
    if (usage.files >= maxFiles) {
      return `File limit (${maxFiles}) reached.`;
    }
    if (usage.bytes + candidateBytes > maxTotalBytes) {
      return `Total workspace byte limit (${maxTotalBytes}) reached.`;
    }
    if (usage.symbols + candidateSymbols > HARD_MAX_INDEX_SYMBOLS) {
      return `Total symbol cap (${HARD_MAX_INDEX_SYMBOLS}) reached.`;
    }
    return undefined;
  }

  private prepareRootScan(rootPath: string): {
    root: RootEntry;
    includeMatchers: Array<(p: string) => boolean>;
    excludeMatchers: Array<(p: string) => boolean>;
    maxFiles: number;
    maxTotalBytes: number;
    maxFileSize: number;
  } {
    let root = this.findRegisteredRoot(rootPath);
    if (!root) {
      this.addRoot(rootPath);
      root = this.findRegisteredRoot(rootPath)!;
    }
    const cfg = root.projectConfig;
    return {
      root,
      includeMatchers: cfg.include.map((p) => compileGlob(p)),
      excludeMatchers: cfg.exclude.map((p) => compileGlob(p)),
      maxFiles: Math.min(cfg.limits.maxFiles ?? HARD_MAX_WORKSPACE_FILES, HARD_MAX_WORKSPACE_FILES),
      maxTotalBytes: Math.min(
        cfg.limits.maxTotalBytes ?? HARD_MAX_WORKSPACE_BYTES,
        HARD_MAX_WORKSPACE_BYTES
      ),
      maxFileSize: Math.min(cfg.limits.maxFileSize ?? DEFAULT_MAX_FILE_SIZE, HARD_MAX_FILE_SIZE),
    };
  }

  private reconcileStaleDiskEntries(rootPath: string, seenDiskFiles: Set<string>): void {
    for (const [filePath, doc] of [...this.docs.entries()]) {
      if (doc.rootPath === rootPath && !doc.isOverlay && !seenDiskFiles.has(filePath)) {
        this.deleteDocument(filePath);
      }
    }
  }

  public indexRoot(rootPath: string): { indexedFiles: number; partialIndex: boolean; reasons: string[] } {
    const { root, includeMatchers, excludeMatchers, maxFiles, maxTotalBytes, maxFileSize } =
      this.prepareRootScan(rootPath);

    const reasons: string[] = [];
    const seenDiskFiles = new Set<string>();
    let totalBytes = 0;
    let totalSymbols = this.rootUsageStats(root.rootPath).symbols;
    let indexedFiles = 0;
    let dirEntriesVisited = 0;

    const stack: Array<{ dir: string; depth: number }> = [{ dir: root.rootPath, depth: 0 }];
    while (stack.length > 0) {
      if (indexedFiles >= maxFiles) {
        reasons.push(`File limit (${maxFiles}) reached.`);
        break;
      }
      if (dirEntriesVisited >= HARD_MAX_DIR_ENTRIES) {
        reasons.push(`Directory entry limit (${HARD_MAX_DIR_ENTRIES}) reached.`);
        break;
      }
      const { dir, depth } = stack.pop()!;
      if (depth > HARD_MAX_TRAVERSAL_DEPTH) {
        reasons.push(`Directory traversal depth limit reached at ${dir}.`);
        continue;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        dirEntriesVisited += 1;
        if (dirEntriesVisited > HARD_MAX_DIR_ENTRIES) {
          reasons.push(`Directory entry limit (${HARD_MAX_DIR_ENTRIES}) reached.`);
          break;
        }
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        let st: fs.Stats;
        try {
          st = fs.lstatSync(full);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) continue; // Security: never follow symlinks
        const rel = path.relative(root.rootPath, full).replace(/\\/g, "/");
        if (excludeMatchers.some((m) => m(rel))) continue;
        if (st.isDirectory()) {
          stack.push({ dir: full, depth: depth + 1 });
        } else if (st.isFile()) {
          if (!isEligibleRelPath(rel, includeMatchers, excludeMatchers)) continue;
          if (indexedFiles >= maxFiles) {
            reasons.push(`File limit (${maxFiles}) reached.`);
            break;
          }
          if (st.size > maxFileSize) {
            reasons.push(`File ${rel} exceeds maxFileSize (${maxFileSize}).`);
            continue;
          }
          if (totalBytes + st.size > maxTotalBytes) {
            reasons.push(`Total workspace byte limit (${maxTotalBytes}) reached.`);
            break;
          }
          if (totalSymbols >= HARD_MAX_INDEX_SYMBOLS) {
            reasons.push(`Total symbol cap (${HARD_MAX_INDEX_SYMBOLS}) reached.`);
            break;
          }
          seenDiskFiles.add(full);
          const existing = this.docs.get(full);
          if (existing?.isOverlay) {
            indexedFiles += 1;
            totalBytes += existing.byteLength;
            totalSymbols += existing.analysis.symbols.length;
            continue;
          }
          const readRes = readBoundedRegularFileWithinRoot(root.rootPath, rel, maxFileSize);
          if (!readRes.ok) {
            reasons.push(`Skipped ${rel}: ${readRes.reason}`);
            continue;
          }
          const cfgEff = this.effectiveConfigForRoot(root);
          const candidateAnalysis = analyzeDocument(readRes.text, cfgEff, this.registry);
          const liveGlobalSymbols = this.rootUsageStats(root.rootPath, full).symbols;
          if (liveGlobalSymbols + candidateAnalysis.symbols.length > HARD_MAX_INDEX_SYMBOLS) {
            reasons.push(`Total symbol cap (${HARD_MAX_INDEX_SYMBOLS}) reached.`);
            break;
          }
          const doc = this.analyzeAndStore(full, root, readRes.text, false);
          indexedFiles += 1;
          totalBytes += doc.byteLength;
          totalSymbols = liveGlobalSymbols + doc.analysis.symbols.length;
        }
      }
    }

    this.reconcileStaleDiskEntries(root.rootPath, seenDiskFiles);
    root.partialIndex = reasons.length > 0;
    root.partialReasons = reasons;
    return { indexedFiles, partialIndex: root.partialIndex, reasons };
  }

  public async indexRootAsync(
    rootPath: string,
    shouldAbort?: () => boolean
  ): Promise<{ indexedFiles: number; partialIndex: boolean; reasons: string[]; aborted: boolean }> {
    const { root, includeMatchers, excludeMatchers, maxFiles, maxTotalBytes, maxFileSize } =
      this.prepareRootScan(rootPath);
    root.scanGeneration = this.nextScanGeneration++;
    const expectedGen = root.scanGeneration;
    const isCancelled = () =>
      Boolean(shouldAbort?.()) || this.roots.get(root.rootPath)?.scanGeneration !== expectedGen;

    const reasons: string[] = [];
    const seenDiskFiles = new Set<string>();
    let totalBytes = 0;
    let totalSymbols = this.rootUsageStats(root.rootPath).symbols;
    let indexedFiles = 0;
    let dirEntriesVisited = 0;
    let entriesSinceYield = 0;
    let lastYieldMs = Date.now();

    const maybeYield = async (): Promise<boolean> => {
      if (isCancelled()) return true;
      if (entriesSinceYield >= 200 || Date.now() - lastYieldMs >= 15) {
        entriesSinceYield = 0;
        await new Promise<void>((resolve) => setImmediate(resolve));
        lastYieldMs = Date.now();
        if (isCancelled()) return true;
      }
      return false;
    };

    const stack: Array<{ dir: string; depth: number }> = [{ dir: root.rootPath, depth: 0 }];
    while (stack.length > 0) {
      if (isCancelled()) {
        return { indexedFiles, partialIndex: true, reasons: ["Indexing aborted."], aborted: true };
      }
      if (indexedFiles >= maxFiles) {
        reasons.push(`File limit (${maxFiles}) reached.`);
        break;
      }
      if (dirEntriesVisited >= HARD_MAX_DIR_ENTRIES) {
        reasons.push(`Directory entry limit (${HARD_MAX_DIR_ENTRIES}) reached.`);
        break;
      }
      const { dir, depth } = stack.pop()!;
      if (depth > HARD_MAX_TRAVERSAL_DEPTH) {
        reasons.push(`Directory traversal depth limit reached at ${dir}.`);
        continue;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        entriesSinceYield += 1;
        if (await maybeYield()) {
          return { indexedFiles, partialIndex: true, reasons: ["Indexing aborted."], aborted: true };
        }
        dirEntriesVisited += 1;
        if (dirEntriesVisited > HARD_MAX_DIR_ENTRIES) {
          reasons.push(`Directory entry limit (${HARD_MAX_DIR_ENTRIES}) reached.`);
          break;
        }
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        let st: fs.Stats;
        try {
          st = fs.lstatSync(full);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) continue;
        const rel = path.relative(root.rootPath, full).replace(/\\/g, "/");
        if (excludeMatchers.some((m) => m(rel))) continue;
        if (st.isDirectory()) {
          stack.push({ dir: full, depth: depth + 1 });
        } else if (st.isFile()) {
          if (!isEligibleRelPath(rel, includeMatchers, excludeMatchers)) continue;
          if (indexedFiles >= maxFiles) {
            reasons.push(`File limit (${maxFiles}) reached.`);
            break;
          }
          if (st.size > maxFileSize) {
            reasons.push(`File ${rel} exceeds maxFileSize (${maxFileSize}).`);
            continue;
          }
          if (totalBytes + st.size > maxTotalBytes) {
            reasons.push(`Total workspace byte limit (${maxTotalBytes}) reached.`);
            break;
          }
          if (totalSymbols >= HARD_MAX_INDEX_SYMBOLS) {
            reasons.push(`Total symbol cap (${HARD_MAX_INDEX_SYMBOLS}) reached.`);
            break;
          }
          seenDiskFiles.add(full);
          const existing = this.docs.get(full);
          if (existing?.isOverlay) {
            indexedFiles += 1;
            totalBytes += existing.byteLength;
            totalSymbols += existing.analysis.symbols.length;
            continue;
          }
          const readRes = readBoundedRegularFileWithinRoot(root.rootPath, rel, maxFileSize);
          if (!readRes.ok) {
            reasons.push(`Skipped ${rel}: ${readRes.reason}`);
            continue;
          }
          if (isCancelled()) {
            return { indexedFiles, partialIndex: true, reasons: ["Indexing aborted."], aborted: true };
          }
          const cfgEff = this.effectiveConfigForRoot(root);
          const candidateAnalysis = analyzeDocument(readRes.text, cfgEff, this.registry);
          const liveGlobalSymbols = this.rootUsageStats(root.rootPath, full).symbols;
          if (liveGlobalSymbols + candidateAnalysis.symbols.length > HARD_MAX_INDEX_SYMBOLS) {
            reasons.push(`Total symbol cap (${HARD_MAX_INDEX_SYMBOLS}) reached.`);
            break;
          }
          const doc = this.analyzeAndStore(full, root, readRes.text, false);
          indexedFiles += 1;
          totalBytes += doc.byteLength;
          totalSymbols = liveGlobalSymbols + doc.analysis.symbols.length;
          entriesSinceYield += 8;
        }
      }
    }

    if (isCancelled()) {
      return { indexedFiles, partialIndex: true, reasons: ["Indexing aborted."], aborted: true };
    }
    this.reconcileStaleDiskEntries(root.rootPath, seenDiskFiles);
    root.partialIndex = reasons.length > 0;
    root.partialReasons = reasons;
    return { indexedFiles, partialIndex: root.partialIndex, reasons, aborted: false };
  }

  public openOverlay(filePath: string, text: string, version = 1): AnalysisResult {
    const { key, root, admittedPath } = this.resolveKey(filePath);
    // Standalone or symlink-blocked documents analyze supplied text without authorizing disk access
    const effectiveRoot = admittedPath ? root : undefined;
    const cfg = this.effectiveConfigForRoot(effectiveRoot);
    const analysis = analyzeDocument(text, cfg, this.registry);
    const existingSymbols = this.rootUsageStats(effectiveRoot?.rootPath ?? "", key).symbols;
    if (existingSymbols + analysis.symbols.length > HARD_MAX_INDEX_SYMBOLS) {
      const remaining = Math.max(0, HARD_MAX_INDEX_SYMBOLS - existingSymbols);
      analysis.symbols.splice(remaining);
      analysis.diagnostics.push({
        code: "MDL-LIM-001",
        message: `Global symbol cap (${HARD_MAX_INDEX_SYMBOLS}) reached; overlay symbol index truncated.`,
        start: 0,
        end: 0,
        severity: "warning",
        certainty: "proven",
      });
    }
    return this.storeAnalyzedOverlay(key, effectiveRoot, text, analysis, version).analysis;
  }

  public updateOverlay(filePath: string, text: string, version: number): AnalysisResult {
    return this.openOverlay(filePath, text, version);
  }

  private storeAnalyzedOverlay(
    key: string,
    root: RootEntry | undefined,
    text: string,
    analysis: AnalysisResult,
    version?: number
  ): IndexedDocument {
    this.reanalyzedCount += 1;
    const floadEdges: FloadEdge[] = root
      ? analysis.documentIndex.floadCalls.map((call) =>
          resolveFloadEdge(
            key,
            call,
            root.rootPath,
            root.projectConfig.sourceRoots,
            root.projectConfig.pathMappings
          )
        )
      : [];
    const doc: IndexedDocument = {
      filePath: key,
      rootPath: root?.rootPath,
      text: analysis.doc.tooLarge ? "" : text,
      byteLength: analysis.doc.tooLarge ? 0 : Buffer.byteLength(text, "utf8"),
      version,
      isOverlay: true,
      analysis,
      floadEdges,
    };
    this.docs.set(key, doc);
    this.updateReverseDeps(doc);
    return doc;
  }

  public closeOverlay(filePath: string): void {
    const { key, root, admittedPath } = this.resolveKey(filePath);
    const existing = this.docs.get(key);
    if (!existing) return;

    if (root && admittedPath) {
      const cfg = this.effectiveConfigForRoot(root);
      const maxFileSize = Math.min(cfg.maxFileSize ?? DEFAULT_MAX_FILE_SIZE, HARD_MAX_FILE_SIZE);
      const adm = admitWorkspaceDiskFile(
        root.rootPath,
        key,
        root.projectConfig,
        maxFileSize,
        root.rawRootPath
      );
      if (adm.admitted) {
        const candidateAnalysis = analyzeDocument(adm.text, cfg, this.registry);
        const capReason = this.checkRootResourceBudget(
          root,
          adm.canonicalPath,
          adm.byteLength,
          candidateAnalysis.symbols.length
        );
        if (!capReason) {
          this.analyzeAndStore(adm.canonicalPath, root, adm.text, false);
          return;
        }
        root.partialIndex = true;
        if (!root.partialReasons.includes(capReason)) root.partialReasons.push(capReason);
      }
    }
    this.deleteDocument(key);
  }

  public upsertDiskFile(filePath: string, text?: string): void {
    const { key, root, admittedPath } = this.resolveKey(filePath);
    if (!root) {
      return; // Never admit or index disk files outside authorized roots
    }
    const existing = this.docs.get(key);
    if (existing?.isOverlay) return; // Overlay takes precedence over disk changes
    if (!admittedPath) {
      this.deleteDocument(key); // Evict stale disk entry if path became a symlink/escaped
      return;
    }

    const cfg = this.effectiveConfigForRoot(root);
    const maxFileSize = Math.min(cfg.maxFileSize ?? DEFAULT_MAX_FILE_SIZE, HARD_MAX_FILE_SIZE);

    if (text !== undefined) {
      const rel = path.relative(root.rootPath, key).replace(/\\/g, "/");
      const inc = root.projectConfig.include.map((p) => compileGlob(p));
      const exc = root.projectConfig.exclude.map((p) => compileGlob(p));
      if (!isEligibleRelPath(rel, inc, exc)) {
        this.deleteDocument(key);
        return;
      }
      const byteLength = Buffer.byteLength(text, "utf8");
      if (byteLength > maxFileSize) {
        this.deleteDocument(key);
        return;
      }
      const candidateAnalysis = analyzeDocument(text, cfg, this.registry);
      const capReason = this.checkRootResourceBudget(
        root,
        key,
        byteLength,
        candidateAnalysis.symbols.length
      );
      if (capReason) {
        this.deleteDocument(key);
        root.partialIndex = true;
        if (!root.partialReasons.includes(capReason)) root.partialReasons.push(capReason);
        return;
      }
      this.analyzeAndStore(key, root, text, false);
      return;
    }

    const adm = admitWorkspaceDiskFile(
      root.rootPath,
      key,
      root.projectConfig,
      maxFileSize,
      root.rawRootPath
    );
    if (!adm.admitted) {
      this.deleteDocument(key);
      return;
    }
    const candidateAnalysis = analyzeDocument(adm.text, cfg, this.registry);
    const capReason = this.checkRootResourceBudget(
      root,
      adm.canonicalPath,
      adm.byteLength,
      candidateAnalysis.symbols.length
    );
    if (capReason) {
      this.deleteDocument(key);
      root.partialIndex = true;
      if (!root.partialReasons.includes(capReason)) root.partialReasons.push(capReason);
      return;
    }
    this.analyzeAndStore(adm.canonicalPath, root, adm.text, false);
  }

  public removeFile(filePath: string): void {
    const { key } = this.resolveKey(filePath);
    const existing = this.docs.get(key);
    if (existing && !existing.isOverlay) {
      this.deleteDocument(key);
    }
  }

  public getDocument(filePath: string): IndexedDocument | undefined {
    return this.docs.get(this.resolveKey(filePath).key);
  }

  public getStats(): {
    files: number;
    totalSymbols: number;
    totalBytes: number;
    reanalyzedCount: number;
  } {
    let totalSymbols = 0;
    let totalBytes = 0;
    for (const d of this.docs.values()) {
      totalSymbols += d.analysis.symbols.length;
      totalBytes += d.byteLength;
    }
    return {
      files: this.docs.size,
      totalSymbols,
      totalBytes,
      reanalyzedCount: this.reanalyzedCount,
    };
  }

  private getScopedDocuments(filePath: string): IndexedDocument[] {
    const { key } = this.resolveKey(filePath);
    const target = this.docs.get(key);
    if (!target) return [];
    if (!target.rootPath) return [target];
    const out: IndexedDocument[] = [];
    for (const doc of this.docs.values()) {
      if (doc.rootPath === target.rootPath) {
        out.push(doc);
      }
    }
    return out;
  }

  private getReachableFileSet(fromFile: string): Set<string> {
    const { key } = this.resolveKey(fromFile);
    const scoped = this.getScopedDocuments(key);
    const edgeMap = new Map<string, FloadEdge[]>();
    for (const doc of scoped) {
      edgeMap.set(doc.filePath, doc.floadEdges);
    }
    const traversal = traverseDependencies([key], edgeMap, HARD_MAX_DEPENDENCY_DEPTH);
    return new Set(traversal.reachableFiles);
  }

  public getFloadEdges(filePath: string): FloadEdge[] {
    return this.docs.get(this.resolveKey(filePath).key)?.floadEdges ?? [];
  }

  public getDocumentSymbols(filePath: string): DocumentSymbolNode[] {
    const doc = this.docs.get(this.resolveKey(filePath).key);
    if (!doc) return [];

    const byRegion = new Map<number, DocumentSymbolNode>();
    const topLevel: DocumentSymbolNode[] = [];

    // Build region hierarchy for nested PROG/REPEAT/BIND/FUNCTION
    for (const reg of doc.analysis.documentIndex.bindingRegions) {
      const node: DocumentSymbolNode = {
        name: reg.kind,
        detail: reg.activationName ? `activation ${reg.activationName}` : undefined,
        kind: "region",
        start: reg.start,
        end: reg.end,
        selectionStart: reg.start,
        selectionEnd: Math.min(reg.end, reg.start + reg.kind.length + 1),
        children: [],
      };
      byRegion.set(reg.id, node);
    }

    for (const sym of doc.analysis.symbols) {
      if (sym.kind === "local") continue;
      const symNode: DocumentSymbolNode = {
        name: sym.rawSpelling,
        detail: sym.params ? `(${sym.params.join(" ")})` : sym.kind,
        kind: sym.kind,
        start: sym.start,
        end: sym.end,
        selectionStart: sym.start,
        selectionEnd: sym.end,
        children: [],
      };
      if (sym.regionId && byRegion.has(sym.regionId) && (sym.kind === "function" || sym.kind === "macro")) {
        const regNode = byRegion.get(sym.regionId)!;
        symNode.start = regNode.start;
        symNode.end = regNode.end;
        symNode.children = regNode.children;
        byRegion.set(sym.regionId, symNode);
        topLevel.push(symNode);
      } else {
        topLevel.push(symNode);
      }
    }

    for (const reg of doc.analysis.documentIndex.bindingRegions) {
      if (reg.kind === "DEFINE" || reg.kind === "DEFMAC") continue;
      const node = byRegion.get(reg.id)!;
      if (reg.parentId && byRegion.has(reg.parentId)) {
        byRegion.get(reg.parentId)!.children.push(node);
      } else {
        topLevel.push(node);
      }
    }

    topLevel.sort((a, b) => a.start - b.start);

    // Enforce HARD_MAX_DOCUMENT_SYMBOLS and HARD_MAX_SYMBOL_DEPTH iteratively
    const out: DocumentSymbolNode[] = [];
    let count = 0;
    const stack: Array<{ src: DocumentSymbolNode; target: DocumentSymbolNode[]; depth: number }> = [];
    for (let i = topLevel.length - 1; i >= 0; i--) {
      stack.push({ src: topLevel[i], target: out, depth: 0 });
    }
    while (stack.length > 0 && count < HARD_MAX_DOCUMENT_SYMBOLS) {
      const { src, target, depth } = stack.pop()!;
      const children: DocumentSymbolNode[] = [];
      target.push({ ...src, children });
      count += 1;
      if (depth < HARD_MAX_SYMBOL_DEPTH) {
        for (let i = src.children.length - 1; i >= 0; i--) {
          stack.push({ src: src.children[i], target: children, depth: depth + 1 });
        }
      }
    }
    return out;
  }

  public searchWorkspaceSymbols(query: string, rootPath?: string): WorkspaceSymbolResult[] {
    const q = query.trim().toLowerCase();
    const targetRoot = rootPath ? this.findRegisteredRoot(rootPath)?.rootPath : undefined;
    const out: WorkspaceSymbolResult[] = [];
    for (const doc of this.docs.values()) {
      if (targetRoot && doc.rootPath !== targetRoot) continue;
      for (const sym of doc.analysis.symbols) {
        if (sym.kind === "local") continue;
        if (q && !sym.pname.toLowerCase().includes(q) && !sym.rawSpelling.toLowerCase().includes(q)) {
          continue;
        }
        out.push({
          name: sym.pname,
          rawSpelling: sym.rawSpelling,
          kind: sym.kind,
          filePath: doc.filePath,
          start: sym.start,
          end: sym.end,
          certainty: sym.certainty,
        });
        if (out.length >= 200) return out;
      }
    }
    return out;
  }

  private occurrenceAt(doc: IndexedDocument, offset: number): AtomOccurrence | undefined {
    const occs = doc.analysis.documentIndex.occurrences;
    let lo = 0;
    let hi = occs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const occ = occs[mid];
      if (offset < occ.start) {
        hi = mid - 1;
      } else if (offset > occ.end) {
        lo = mid + 1;
      } else {
        return occ;
      }
    }
    return undefined;
  }

  public findDefinitions(filePath: string, offset: number): DefinitionResult {
    const doc = this.docs.get(this.resolveKey(filePath).key);
    if (!doc) return { candidates: [], ambiguous: false };

    const tok = tokenAt(doc.analysis.doc.tokens, offset);
    if (!tok || tok.kind !== "atom") {
      return { candidates: [], ambiguous: false };
    }

    const targetKey = atomIdentityKey(tok);
    const occ = this.occurrenceAt(doc, offset);

    // 1. Explicit local binding (.X, <SET X ...>, param) NEVER falls through to globals/functions
    if (
      occ &&
      (occ.role === "local-ref" || occ.role === "assignment-local" || occ.role === "param")
    ) {
      const localCands: DefinitionCandidate[] = [];
      if (occ.regionId !== undefined) {
        const regionMap = new Map<number, BindingRegion>();
        for (const r of doc.analysis.documentIndex.bindingRegions) {
          regionMap.set(r.id, r);
        }
        let curId: number | undefined = occ.regionId;
        while (curId !== undefined) {
          const reg = regionMap.get(curId);
          if (!reg) break;
          for (const p of reg.params) {
            if (atomIdentityKey(p) === targetKey) {
              localCands.push({
                filePath: doc.filePath,
                start: p.start,
                end: p.end,
                kind: "local",
                name: p.pname,
                rawSpelling: p.rawSpelling,
                certainty: "likely",
                reason: `Parameter in enclosing ${reg.kind} binding region`,
              });
            }
          }
          curId = reg.parentId;
        }
        for (const sym of doc.analysis.symbols) {
          if (sym.kind === "local" && sym.regionId === occ.regionId && atomIdentityKey(sym) === targetKey) {
            if (!localCands.some((c) => c.start === sym.start && c.end === sym.end)) {
              localCands.push({
                filePath: doc.filePath,
                start: sym.start,
                end: sym.end,
                kind: "local",
                name: sym.pname,
                rawSpelling: sym.rawSpelling,
                certainty: "likely",
                reason: "Local SET/activation binding in region",
              });
            }
          }
        }
      }
      const capped = localCands.slice(0, HARD_MAX_DEFINITIONS);
      return {
        candidates: capped,
        ambiguous: capped.length > 1,
        note:
          capped.length === 0
            ? "No static local binding found in enclosing region; MDL dynamic binding may resolve at runtime."
            : undefined,
      };
    }

    // 2. Global / Function / Macro / Type candidates across scoped workspace files
    const scoped = this.getScopedDocuments(doc.filePath);
    const reachable = this.getReachableFileSet(doc.filePath);
    const candidates: DefinitionCandidate[] = [];

    for (const d of scoped) {
      for (const sym of d.analysis.symbols) {
        if (sym.kind === "local") continue;
        if (atomIdentityKey(sym) !== targetKey) continue;
        const isReachable = d.filePath === doc.filePath || reachable.has(d.filePath);
        candidates.push({
          filePath: d.filePath,
          start: sym.start,
          end: sym.end,
          kind: sym.kind,
          name: sym.pname,
          rawSpelling: sym.rawSpelling,
          certainty: isReachable ? "likely" : "unknown",
          reason: isReachable
            ? `Defined in ${d.filePath === doc.filePath ? "current file" : "FLOAD-reachable file"}`
            : "Same-OBLIST definition in workspace (FLOAD reachability unconfirmed)",
        });
      }
    }

    candidates.sort((a, b) => {
      if (a.filePath === doc.filePath && b.filePath !== doc.filePath) return -1;
      if (b.filePath === doc.filePath && a.filePath !== doc.filePath) return 1;
      if (a.certainty === "likely" && b.certainty !== "likely") return -1;
      if (b.certainty === "likely" && a.certainty !== "likely") return 1;
      return a.filePath.localeCompare(b.filePath) || a.start - b.start;
    });

    const capped = candidates.slice(0, HARD_MAX_DEFINITIONS);
    return {
      candidates: capped,
      ambiguous: capped.length > 1,
      note:
        capped.length > 1
          ? "Multiple plausible definitions found; MDL dynamic binding prevents selecting a single definitive target."
          : undefined,
    };
  }

  public findReferences(
    filePath: string,
    offset: number,
    includeDeclaration = true
  ): ReferencesResult {
    const doc = this.docs.get(this.resolveKey(filePath).key);
    if (!doc) return { references: [], hasDynamicCaveat: true };

    const tok = tokenAt(doc.analysis.doc.tokens, offset);
    if (!tok || tok.kind !== "atom") {
      return { references: [], hasDynamicCaveat: true };
    }

    const targetPname = tok.pname;
    const targetKey = atomIdentityKey(tok);
    const sourceOcc = this.occurrenceAt(doc, offset);
    const isLocalTarget =
      sourceOcc?.role === "param" ||
      sourceOcc?.role === "local-ref" ||
      sourceOcc?.role === "assignment-local";
    const scoped = this.getScopedDocuments(doc.filePath);
    const references: ReferenceCandidate[] = [];

    for (const d of scoped) {
      for (const occ of d.analysis.documentIndex.occurrences) {
        if (occ.pname !== targetPname) continue;
        const isDecl =
          occ.role === "definition" || occ.role === "param" || occ.role === "declaration";
        if (!includeDeclaration && isDecl) continue;

        const occIsLocal =
          occ.role === "param" || occ.role === "local-ref" || occ.role === "assignment-local";
        let matchKind: "exact-binding" | "apparent-name" = "apparent-name";
        let certainty: "proven" | "likely" | "unknown" = "unknown";

        if (isLocalTarget) {
          if (
            sourceOcc?.regionId !== undefined &&
            occIsLocal &&
            d.filePath === doc.filePath &&
            occ.regionId === sourceOcc.regionId &&
            occ.identityKey === targetKey
          ) {
            matchKind = "exact-binding";
            certainty = "likely";
          }
        } else if (!occIsLocal && occ.identityKey === targetKey) {
          matchKind = "exact-binding";
          certainty = "likely";
        }

        references.push({
          filePath: d.filePath,
          start: occ.start,
          end: occ.end,
          matchKind,
          role: occ.role,
          certainty,
        });
        if (references.length >= HARD_MAX_REFERENCES) {
          return { references, hasDynamicCaveat: true };
        }
      }
    }

    return {
      references,
      hasDynamicCaveat: true,
    };
  }

  public findDocumentHighlights(filePath: string, offset: number): DocumentHighlightCandidate[] {
    const doc = this.docs.get(this.resolveKey(filePath).key);
    if (!doc) return [];
    const tok = tokenAt(doc.analysis.doc.tokens, offset);
    if (!tok || tok.kind !== "atom") return [];
    const targetKey = atomIdentityKey(tok);
    const out: DocumentHighlightCandidate[] = [];
    for (const occ of doc.analysis.documentIndex.occurrences) {
      if (occ.identityKey !== targetKey) continue;
      const kind: DocumentHighlightCandidate["kind"] =
        occ.role === "definition" ||
        occ.role === "assignment-global" ||
        occ.role === "assignment-local" ||
        occ.role === "param"
          ? "write"
          : "read";
      out.push({ start: occ.start, end: occ.end, kind });
    }
    return out;
  }

  public getCompletions(filePath: string, offset: number): WorkspaceCompletionCandidate[] {
    const doc = this.docs.get(this.resolveKey(filePath).key);
    if (!doc) return [];

    // Compute exact replacement span preserving ., ,, #, and OBLIST trailers using lexer metadata
    const tok = tokenAt(doc.analysis.doc.tokens, Math.max(0, offset - 1));
    let replaceStart = offset;
    let replaceEnd = offset;
    let typedPrefix = "";
    let prefixChar: string | undefined;

    if (tok && tok.kind === "atom" && offset >= tok.start && offset <= tok.end) {
      if (tok.trailerStartOffset !== undefined && offset > tok.trailerStartOffset) {
        // Inside OBLIST trailer (e.g. FOO!-OB|L): do not corrupt pname before !-
        return [];
      }
      const pnameEnd = tok.trailerStartOffset ?? tok.end;
      replaceStart = tok.start;
      replaceEnd = pnameEnd;
      typedPrefix = doc.text.slice(replaceStart, Math.min(pnameEnd, offset));
      if (tok.start > 0) {
        const prev = tokenAt(doc.analysis.doc.tokens, tok.start - 1);
        if (prev && prev.kind === "prefix") prefixChar = prev.prefix;
      }
    } else if (tok && tok.kind === "hashType") {
      replaceStart = tok.start + 1; // Preserve '#'
      replaceEnd = tok.end;
      typedPrefix = doc.text.slice(replaceStart, Math.min(tok.end, offset));
      prefixChar = "#";
    } else if (tok && tok.kind === "prefix") {
      prefixChar = tok.prefix;
    }

    const base = getLocalCompletions(doc.analysis, offset, this.registry);
    const byLabel = new Map<string, WorkspaceCompletionCandidate>();
    const typedUpper = typedPrefix.toUpperCase();
    for (const c of base) {
      let score = 50;
      if (typedPrefix) {
        if (c.label.startsWith(typedPrefix)) score = 5;
        else if (c.label.toUpperCase().startsWith(typedUpper)) score = 80;
        else score = 90;
      }
      byLabel.set(`${c.kind}:${c.label}`, {
        ...c,
        replaceStart,
        replaceEnd,
        sortScore: score,
      });
    }

    // Add workspace globals/functions/macros/types (never indiscriminate locals from other files)
    if (prefixChar !== ".") {
      const scoped = this.getScopedDocuments(doc.filePath);
      const reachable = this.getReachableFileSet(doc.filePath);
      for (const d of scoped) {
        if (d.filePath === doc.filePath) continue;
        const isReach = reachable.has(d.filePath);
        for (const sym of d.analysis.symbols) {
          if (sym.kind === "local") continue;
          if (prefixChar === "#" && sym.kind !== "type") continue;
          const exactMatch = !typedPrefix || sym.pname.startsWith(typedPrefix);
          const ciMatch = !exactMatch && sym.pname.toUpperCase().startsWith(typedUpper);
          if (!exactMatch && !ciMatch) continue;
          const key = `${sym.kind}:${sym.pname}`;
          if (byLabel.has(key)) continue;
          byLabel.set(key, {
            label: sym.pname,
            kind: sym.kind === "global" ? "variable" : sym.kind === "type" ? "type" : "function",
            detail: `${isReach ? "FLOAD" : "Workspace"} ${sym.kind} (${path.basename(d.filePath)})`,
            replaceStart,
            replaceEnd,
            sortScore: exactMatch ? (isReach ? 15 : 35) : 80,
          });
        }
      }
    }

    const results = [...byLabel.values()];
    results.sort((a, b) => a.sortScore - b.sortScore || a.label.localeCompare(b.label));
    return results.slice(0, HARD_MAX_COMPLETION_RESULTS);
  }

  private formatUserSignature(sym: SymbolDef): string {
    const details = sym.paramDetails ?? [];
    const parts: string[] = [];
    let lastMode: ParamDetail["kind"] | undefined;
    for (const p of details) {
      if (p.kind === "aux") continue; // Never show AUX/EXTRA as caller-supplied
      if (p.kind === "optional" && lastMode !== "optional") parts.push('"OPTIONAL"');
      else if (p.kind === "tuple" && lastMode !== "tuple") parts.push('"TUPLE"');
      else if (p.kind === "args" && lastMode !== "args") parts.push('"ARGS"');
      parts.push(p.kind === "quoted" ? `'${p.pname}` : p.pname);
      lastMode = p.kind;
    }
    return `<${sym.pname}${parts.length > 0 ? " " + parts.join(" ") : ""}>`;
  }

  public getHover(filePath: string, offset: number): { markdown: string; start: number; end: number } | undefined {
    const doc = this.docs.get(this.resolveKey(filePath).key);
    if (!doc) return undefined;

    const base = getLocalHover(doc.analysis, offset, this.registry);
    const tok = tokenAt(doc.analysis.doc.tokens, offset);
    if (!tok || tok.kind !== "atom") return base;

    const defs = this.findDefinitions(filePath, offset);
    const workspaceLines: string[] = [];
    if (defs.candidates.length > 0) {
      const targetKey = atomIdentityKey(tok);
      const scoped = this.getScopedDocuments(doc.filePath);
      const matchedSyms: Array<{ sym: SymbolDef; file: string }> = [];
      for (const d of scoped) {
        for (const s of d.analysis.symbols) {
          if (atomIdentityKey(s) === targetKey && (s.kind === "function" || s.kind === "macro")) {
            matchedSyms.push({ sym: s, file: d.filePath });
          }
        }
      }
      if (matchedSyms.length === 1) {
        const sig = this.formatUserSignature(matchedSyms[0].sym);
        workspaceLines.push(`\`\`\`mdl\n${sig}\n\`\`\``);
      } else if (matchedSyms.length > 1) {
        workspaceLines.push(
          `**Ambiguous definitions (${matchedSyms.length})**: MDL dynamic binding prevents selecting a single definitive signature:`
        );
        for (const m of matchedSyms.slice(0, 3)) {
          workspaceLines.push(
            `\`\`\`mdl\n${this.formatUserSignature(m.sym)}\n\`\`\` (${escapeMarkdown(path.basename(m.file))})`
          );
        }
      }
      for (const c of defs.candidates.slice(0, 5)) {
        const line = (this.docs.get(c.filePath)?.analysis.lineIndex.positionAt(c.start).line ?? 0) + 1;
        workspaceLines.push(
          `- **${escapeMarkdown(c.kind)}** \`${escapeMarkdown(c.rawSpelling)}\` in ${escapeMarkdown(path.basename(c.filePath))}:${line} (${c.certainty})`
        );
      }
    }

    if (workspaceLines.length === 0) return base;
    const wsMd = workspaceLines.join("\n\n");
    if (base) {
      return {
        markdown: `${base.markdown}\n\n---\n\n${wsMd}`,
        start: base.start,
        end: base.end,
      };
    }
    return {
      markdown: wsMd,
      start: tok.start,
      end: tok.end,
    };
  }

  public getSignatureHelp(
    filePath: string,
    offset: number
  ): ReturnType<typeof getLocalSignatureHelp> {
    const doc = this.docs.get(this.resolveKey(filePath).key);
    if (!doc) return undefined;
    const localSig = getLocalSignatureHelp(doc.analysis, offset, this.registry);
    if (localSig) return localSig;

    // Walk CST to find innermost Form containing offset
    let cur = doc.analysis.doc as { children: import("@mdl-tools/syntax").CstNode[]; kind: string };
    let innermostForm: import("@mdl-tools/syntax").CstNode | undefined;
    while (true) {
      let next: import("@mdl-tools/syntax").CstNode | undefined;
      for (const ch of cur.children) {
        if (offset >= ch.start && offset <= ch.end) {
          next = ch;
          break;
        }
      }
      if (!next) break;
      if (next.kind === "Form") innermostForm = next;
      cur = next;
    }
    if (!innermostForm) return undefined;
    const elems = innermostForm.children.filter(
      (c) => c.kind !== "Comment" && c.kind !== "LangLine"
    );
    if (elems.length === 0) return undefined;
    const head = elems[0];
    if (head.kind !== "Atom" || head.token?.kind !== "atom") return undefined;

    const defs = this.findDefinitions(filePath, head.start + 1);
    if (defs.candidates.length !== 1) return undefined; // Ambiguous or unknown -> do not guess
    const cand = defs.candidates[0];
    if (cand.kind !== "function" && cand.kind !== "macro") return undefined;
    const targetDoc = this.docs.get(cand.filePath);
    const sym = targetDoc?.analysis.symbols.find(
      (s) => s.start === cand.start && s.end === cand.end
    );
    if (!sym || !sym.paramDetails) return undefined;
    const callerParams = sym.paramDetails.filter((p) => p.kind !== "aux");
    let activeParameter = 0;
    for (let i = 1; i < elems.length; i++) {
      if (elems[i].end <= offset) {
        activeParameter += 1;
      } else {
        break;
      }
    }
    return {
      label: this.formatUserSignature(sym),
      documentation: `Workspace ${sym.kind} defined in ${path.basename(cand.filePath)}`,
      parameters: callerParams.map((p) => ({ label: p.pname })),
      activeParameter: Math.min(activeParameter, Math.max(0, callerParams.length - 1)),
    };
  }

  public getSemanticTokens(filePath: string): SemanticTokenEntry[] {
    const doc = this.docs.get(this.resolveKey(filePath).key);
    if (!doc || doc.analysis.doc.tooLarge) return [];

    const entries: SemanticTokenEntry[] = [];
    const seen = new Set<string>();
    const pushToken = (
      start: number,
      end: number,
      tokenType: SemanticTokenType,
      modifiers: SemanticTokenModifier[] = []
    ) => {
      if (end <= start) return;
      const pos = doc.analysis.lineIndex.positionAt(start);
      const endPos = doc.analysis.lineIndex.positionAt(end);
      // Keep single-line semantic tokens for strict LSP compatibility
      if (pos.line !== endPos.line) return;
      const length = endPos.character - pos.character;
      if (length <= 0) return;
      const key = `${pos.line}:${pos.character}`;
      if (seen.has(key)) return;
      seen.add(key);
      entries.push({ line: pos.line, startChar: pos.character, length, tokenType, modifiers });
    };

    const userDefinedNames = new Set<string>();
    const manifestKeys = new Set<string>();
    const symBySpan = new Map<string, SymbolDef>();
    for (const s of doc.analysis.symbols) {
      userDefinedNames.add(atomIdentityKey(s));
      symBySpan.set(`${s.start}:${s.end}`, s);
      if (s.isManifest) {
        manifestKeys.add(atomIdentityKey(s));
      }
    }

    for (const occ of doc.analysis.documentIndex.occurrences) {
      if (entries.length >= HARD_MAX_SEMANTIC_TOKENS) break;
      if (occ.role === "type-ref") {
        const typeName = occ.pname;
        const isBuiltin = Boolean(getType(typeName, this.registry));
        pushToken(
          occ.start,
          occ.end,
          occ.evalContext === "decl-syntax" ? "declaration" : "type",
          isBuiltin ? ["defaultLibrary"] : []
        );
      } else if (occ.role === "definition" || occ.role === "declaration") {
        const sym = symBySpan.get(`${occ.start}:${occ.end}`);
        const tt: SemanticTokenType =
          sym?.kind === "macro"
            ? "macro"
            : sym?.kind === "type"
            ? "type"
            : sym?.kind === "global"
            ? "variable"
            : "function";
        const mods: SemanticTokenModifier[] =
          occ.role === "declaration"
            ? sym?.isManifest
              ? ["declaration", "readonly"]
              : ["declaration"]
            : ["definition"];
        pushToken(occ.start, occ.end, tt, mods);
      } else if (occ.role === "param") {
        pushToken(occ.start, occ.end, "parameter", ["declaration"]);
      } else if (occ.role === "local-ref" || occ.role === "assignment-local") {
        pushToken(occ.start, occ.end, "variable", []);
      } else if (occ.role === "global-ref" || occ.role === "assignment-global") {
        pushToken(
          occ.start,
          occ.end,
          "variable",
          manifestKeys.has(occ.identityKey) ? ["readonly"] : []
        );
      } else if (occ.role === "invocation") {
        const unqualified = occ.trailers.length === 0 || (occ.trailers.length === 1 && occ.trailers[0] === "");
        const subr = unqualified ? getSubroutine(occ.pname, this.registry) : undefined;
        if (FSUBR_KEYWORDS.has(occ.pname) && unqualified) {
          pushToken(occ.start, occ.end, "keyword", ["defaultLibrary"]);
        } else if (subr) {
          pushToken(occ.start, occ.end, "function", ["defaultLibrary"]);
        } else if (userDefinedNames.has(occ.identityKey)) {
          pushToken(occ.start, occ.end, "function", []);
        }
      }
    }

    entries.sort((a, b) => a.line - b.line || a.startChar - b.startChar);
    return entries;
  }

  public getWorkspaceDiagnostics(filePath: string): AnalysisDiagnostic[] {
    const doc = this.docs.get(this.resolveKey(filePath).key);
    if (!doc) return [];
    const diags = [...doc.analysis.diagnostics];

    const root = doc.rootPath ? this.roots.get(doc.rootPath) : undefined;
    const cfg = this.effectiveConfigForRoot(root);
    const pushWspDiag = (d: AnalysisDiagnostic) => {
      const override = cfg.rules?.[d.code];
      if (override === "off") return;
      diags.push(override ? { ...d, severity: override } : d);
    };

    if (root && root.configErrors.length > 0) {
      pushWspDiag({
        code: "MDL-WSP-003",
        message: `Invalid mdl.project.json (${root.configErrors[0]}); using fallback defaults.`,
        start: 0,
        end: 0,
        severity: "warning",
        certainty: "proven",
      });
    }

    if (root?.partialIndex) {
      pushWspDiag({
        code: "MDL-WSP-001",
        message: `Workspace index is partial (${root.partialReasons[0] ?? "limit reached"}); cross-file results may be incomplete.`,
        start: 0,
        end: 0,
        severity: "info",
        certainty: "proven",
      });
    }

    for (const edge of doc.floadEdges) {
      if (edge.status === "missing" || edge.status === "external-blocked" || edge.status === "historical-unmapped") {
        pushWspDiag({
          code: "MDL-WSP-002",
          message: `FLOAD dependency '${edge.requestedSpec ?? "<dynamic>"}' is ${edge.status}${edge.reason ? `: ${edge.reason}` : ""}`,
          start: edge.start,
          end: edge.end,
          severity: edge.status === "external-blocked" ? "warning" : "info",
          certainty: "proven",
        });
      }
    }

    return diags;
  }
}
