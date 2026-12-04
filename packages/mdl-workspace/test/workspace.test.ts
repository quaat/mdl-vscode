import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  compileGlob,
  DEFAULT_PROJECT_CONFIG,
  HARD_MAX_CONFIG_BYTES,
  mergeAnalysisConfig,
  traverseDependencies,
  validateProjectConfig,
  WorkspaceIndex,
} from "../src/index";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");

describe("@mdl-tools/workspace (M3B)", () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mdl-ws-test-")));

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("validates mdl.project.json schema and merges precedence (defaults < project < editor < CLI)", () => {
    const ok = validateProjectConfig({
      schemaVersion: 1,
      profile: "mdl-racket",
      pathMappings: { "PRIM NBIN": "src/prim.mud" },
      rules: { "MDL-SEM-004": "info" },
    });
    assert.strictEqual(ok.valid, true);

    const bad = validateProjectConfig({
      schemaVersion: 2,
      pathMappings: { "X": "../outside.mud" },
      extra: true,
    });
    assert.strictEqual(bad.valid, false);
    assert.ok(bad.errors.length >= 3);

    const merged = mergeAnalysisConfig(
      ok.config,
      { profile: "historical", rules: { "MDL-SEM-004": "warning" } },
      { rules: { "MDL-SEM-004": "error" } }
    );
    assert.strictEqual(merged.profile, "historical");
    assert.strictEqual(merged.rules["MDL-SEM-004"], "error");
  });

  it("handles FLOAD resolution, cycles, ITS unmapped paths, pathMappings, and symlink escape blocks", () => {
    const ws = path.join(tmpDir, "fload-ws");
    const outside = path.join(tmpDir, "outside.mud");
    fs.mkdirSync(path.join(ws, "sub"), { recursive: true });
    fs.writeFileSync(outside, "<SETG SECRET 1>\n", "utf8");
    fs.writeFileSync(path.join(ws, "a.mud"), '<FLOAD "b.mud">\n<COND (.FLAG <FLOAD "sub/c.mud">)>\n<FLOAD .DYN>\n<FLOAD "PRIM NBIN">\n<FLOAD "../outside.mud">\n<FLOAD "missing.mud">\n', "utf8");
    fs.writeFileSync(path.join(ws, "b.mud"), '<FLOAD "a.mud">\n', "utf8");
    fs.writeFileSync(path.join(ws, "sub", "c.mud"), "<SETG OK 1>\n", "utf8");
    fs.symlinkSync(outside, path.join(ws, "escape.mud"));
    fs.writeFileSync(path.join(ws, "sym.mud"), '<FLOAD "escape.mud">\n', "utf8");

    const idx = new WorkspaceIndex();
    idx.addRoot(ws, {
      ...DEFAULT_PROJECT_CONFIG,
      pathMappings: { "MAPPED SPEC": "sub/c.mud" },
    });
    idx.indexRoot(ws);

    const aEdges = idx.getFloadEdges(path.join(ws, "a.mud"));
    assert.strictEqual(aEdges[0].status, "resolved");
    assert.strictEqual(aEdges[1].status, "conditional");
    assert.strictEqual(aEdges[2].status, "dynamic");
    assert.strictEqual(aEdges[3].status, "historical-unmapped");
    assert.strictEqual(aEdges[4].status, "external-blocked");
    assert.strictEqual(aEdges[5].status, "missing");

    const symEdges = idx.getFloadEdges(path.join(ws, "sym.mud"));
    assert.strictEqual(symEdges[0].status, "external-blocked");

    // In-workspace symlink pointing to another in-workspace file is still blocked
    fs.symlinkSync(path.join(ws, "b.mud"), path.join(ws, "in-ws-link.mud"));
    idx.openOverlay(path.join(ws, "in-ws-sym.mud"), '<FLOAD "in-ws-link.mud">\n', 1);
    assert.strictEqual(idx.getFloadEdges(path.join(ws, "in-ws-sym.mud"))[0].status, "external-blocked");

    // Virtual URIs never leak into file roots
    idx.openOverlay("\0virtual:untitled:Untitled-1", "<HELPER 10>\n", 1);
    assert.strictEqual(idx.findDefinitions("\0virtual:untitled:Untitled-1", 2).candidates.length, 0);

    // Cycle detection
    const edgeMap = new Map([
      [path.join(ws, "a.mud"), aEdges],
      [path.join(ws, "b.mud"), idx.getFloadEdges(path.join(ws, "b.mud"))],
    ]);
    const trav = traverseDependencies([path.join(ws, "a.mud")], edgeMap);
    assert.ok(trav.cycles.length >= 1);
    assert.ok(trav.reachableFiles.includes(path.join(ws, "b.mud")));
  });

  it("provides cross-file definitions (ambiguous preserved), references, hover, signature help, completion, and semantic tokens", () => {
    const ws = path.join(tmpDir, "nav-ws");
    fs.mkdirSync(ws, { recursive: true });
    const defsFile = path.join(ws, "defs.mud");
    const mainFile = path.join(ws, "main.mud");
    const dupFile = path.join(ws, "dup.mud");

    const defsSrc = '<DEFINE HELPER (X "OPT" Y "AUX" SECRET) #DECL ((X) FIX) <PROG ((Z 1)) <+ .X .Z>>>\n<DEFINE AMBIG (A) .A>\n';
    const dupSrc = "<DEFINE AMBIG (B) .B>\n";
    const mainSrc = '<FLOAD "defs.mud">\n<HELPER 10>\n<AMBIG 1>\n<HELPER!-OTHER 1>\n';

    fs.writeFileSync(defsFile, defsSrc, "utf8");
    fs.writeFileSync(dupFile, dupSrc, "utf8");
    fs.writeFileSync(mainFile, mainSrc, "utf8");

    const idx = new WorkspaceIndex();
    idx.addRoot(ws);
    idx.indexRoot(ws);

    // Cross-file definition
    const defRes = idx.findDefinitions(mainFile, mainSrc.indexOf("HELPER 10") + 2);
    assert.strictEqual(defRes.candidates.length, 1);
    assert.strictEqual(defRes.candidates[0].filePath, defsFile);
    assert.strictEqual(defRes.ambiguous, false);

    // Ambiguous definition returns BOTH candidates rather than picking first
    const ambigRes = idx.findDefinitions(mainFile, mainSrc.indexOf("AMBIG 1") + 2);
    assert.strictEqual(ambigRes.candidates.length, 2);
    assert.strictEqual(ambigRes.ambiguous, true);

    // References distinguish exact-binding vs apparent-name (OBLIST-qualified HELPER!-OTHER)
    const refs = idx.findReferences(defsFile, defsSrc.indexOf("HELPER") + 2, true);
    assert.strictEqual(refs.hasDynamicCaveat, true);
    assert.ok(refs.references.some((r) => r.filePath === mainFile && r.matchKind === "exact-binding"));
    assert.ok(refs.references.some((r) => r.filePath === mainFile && r.matchKind === "apparent-name"));

    // Hover & SignatureHelp exclude AUX ("SECRET")
    const hover = idx.getHover(mainFile, mainSrc.indexOf("HELPER 10") + 2);
    assert.ok(hover?.markdown.includes("HELPER"));
    assert.strictEqual(hover?.markdown.includes("SECRET"), false);

    const sig = idx.getSignatureHelp(mainFile, mainSrc.indexOf("10>") + 2);
    assert.ok(sig);
    assert.strictEqual(sig!.label, '<HELPER X "OPTIONAL" Y>');
    assert.strictEqual(sig!.parameters.some((p) => p.label === "SECRET"), false);
    assert.strictEqual(sig!.activeParameter, 1);

    // Document symbols include nested PROG
    const docSyms = idx.getDocumentSymbols(defsFile);
    assert.strictEqual(docSyms[0].name, "HELPER");
    assert.strictEqual(docSyms[0].children.length, 1);
    assert.strictEqual(docSyms[0].children[0].name, "PROG");

    // Semantic tokens are sorted and non-overlapping
    const semTokens = idx.getSemanticTokens(defsFile);
    assert.ok(semTokens.length >= 5);
    for (let i = 1; i < semTokens.length; i++) {
      const prev = semTokens[i - 1];
      const cur = semTokens[i];
      assert.ok(
        cur.line > prev.line ||
          (cur.line === prev.line && cur.startChar >= prev.startChar + prev.length)
      );
    }

    // Completion preserves '.' and '#' prefixes via replacement ranges
    const compSrc = '<FLOAD "defs.mud">\n<DEFINE LOCALFN (MYVAR) .MY>';
    idx.openOverlay(mainFile, compSrc, 2);
    const comps = idx.getCompletions(mainFile, compSrc.indexOf(".MY") + 3);
    const myVar = comps.find((c) => c.label === "MYVAR");
    assert.ok(myVar);
    assert.strictEqual(compSrc.slice(myVar!.replaceStart, myVar!.replaceEnd), "MY");
  });

  it("enforces multi-root isolation and incremental invalidation", () => {
    const rootA = path.join(tmpDir, "root-a");
    const rootB = path.join(tmpDir, "root-b");
    fs.mkdirSync(rootA, { recursive: true });
    fs.mkdirSync(rootB, { recursive: true });
    const fileA = path.join(rootA, "a.mud");
    const fileB = path.join(rootB, "b.mud");
    fs.writeFileSync(fileA, "<DEFINE ONLY-IN-A (X) .X>\n", "utf8");
    fs.writeFileSync(fileB, "<ONLY-IN-A 1>\n", "utf8");

    const idx = new WorkspaceIndex();
    idx.addRoot(rootA);
    idx.addRoot(rootB);
    idx.indexRoot(rootA);
    idx.indexRoot(rootB);

    const beforeCount = idx.getStats().reanalyzedCount;
    assert.strictEqual(idx.findDefinitions(fileB, 2).candidates.length, 0);
    assert.strictEqual(idx.searchWorkspaceSymbols("ONLY-IN-A", rootB).length, 0);
    assert.strictEqual(idx.searchWorkspaceSymbols("ONLY-IN-A", rootA).length, 1);

    // Updating one overlay only re-analyzes that single file
    idx.openOverlay(fileB, "<DEFINE NEW-IN-B (Y) .Y>\n", 1);
    assert.strictEqual(idx.getStats().reanalyzedCount, beforeCount + 1);
    idx.closeOverlay(fileB);
    assert.strictEqual(idx.getStats().reanalyzedCount, beforeCount + 2);
  });

  it("indexes pinned Zork and mdl_websrv corpora without uncaught exceptions", function () {
    const zorkDir = path.join(REPO_ROOT, ".cache", "corpora", "mdlzork", "mdlzork_771212", "patched_confusion");
    const websrvDir = path.join(REPO_ROOT, ".cache", "corpora", "mdl_websrv");
    if (!fs.existsSync(zorkDir) || !fs.existsSync(websrvDir)) {
      if (process.env.MDL_CI_STRICT === "1") {
        assert.fail("Corpora missing in MDL_CI_STRICT=1 mode");
      }
      this.skip();
      return;
    }

    const idx = new WorkspaceIndex();
    idx.addRoot(zorkDir);
    const zRes = idx.indexRoot(zorkDir);
    assert.ok(zRes.indexedFiles >= 10);

    idx.addRoot(websrvDir);
    const wRes = idx.indexRoot(websrvDir);
    assert.ok(wRes.indexedFiles >= 3);
  });

  it("enforces unified filesystem admission, lifecycle caps, rescan reconciliation, reverse deps, and ReDoS-safe globs", async () => {
    // 1. ReDoS immunity
    const evilGlob = compileGlob("a*".repeat(25) + "b");
    const t0 = performance.now();
    assert.strictEqual(evilGlob("a".repeat(200)), false);
    assert.ok(performance.now() - t0 < 20, "Glob matcher must be linear/polynomial without backtracking");

    // 2. Filesystem admission on upsertDiskFile, closeOverlay, and nested mdl.project.json
    const ws = path.join(tmpDir, "sec-ws");
    const outsideDir = path.join(tmpDir, "outside-sec");
    fs.mkdirSync(path.join(ws, "sub"), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const outsideFile = path.join(outsideDir, "secret.mdl");
    fs.writeFileSync(outsideFile, "<DEFINE SECRET-FN () 1>\n", "utf8");
    const insideFile = path.join(ws, "main.mdl");
    fs.writeFileSync(insideFile, '<FLOAD "my dir/helper.mdl">\n<HELPER-SPACE>\n', "utf8");
    fs.mkdirSync(path.join(ws, "my dir"), { recursive: true });
    const spaceFile = path.join(ws, "my dir", "helper.mdl");
    fs.writeFileSync(spaceFile, "<DEFINE HELPER-SPACE () 42>\n", "utf8");
    const excludedFile = path.join(ws, "ignored.txt");
    fs.writeFileSync(excludedFile, "<DEFINE IGNORED-FN () 1>\n", "utf8");
    const symFile = path.join(ws, "sym.mdl");
    fs.symlinkSync(outsideFile, symFile);

    const idx = new WorkspaceIndex();
    idx.addRoot(ws, {
      ...DEFAULT_PROJECT_CONFIG,
      limits: { maxFiles: 3, maxFileSize: 2048 },
    });
    idx.indexRoot(ws);

    // Modern FLOAD with spaces resolves normally
    const edges = idx.getFloadEdges(insideFile);
    assert.strictEqual(edges.length, 1);
    assert.strictEqual(edges[0].status, "resolved");
    assert.strictEqual(edges[0].targetPath, spaceFile);

    // Malicious upsertDiskFile outside root, symlinked, or excluded must be rejected
    idx.upsertDiskFile(outsideFile);
    assert.strictEqual(idx.getDocument(outsideFile), undefined);
    idx.upsertDiskFile(symFile);
    assert.strictEqual(idx.getDocument(symFile), undefined);
    idx.upsertDiskFile(excludedFile);
    assert.strictEqual(idx.getDocument(excludedFile), undefined);

    // Oversized file rejected on upsertDiskFile and closeOverlay
    const bigFile = path.join(ws, "big.mdl");
    fs.writeFileSync(bigFile, "; " + "x".repeat(3000) + "\n", "utf8");
    idx.upsertDiskFile(bigFile);
    assert.strictEqual(idx.getDocument(bigFile), undefined);
    idx.openOverlay(bigFile, "<DEFINE TEMP-BIG () 1>\n", 1);
    assert.ok(idx.getDocument(bigFile));
    idx.closeOverlay(bigFile);
    assert.strictEqual(idx.getDocument(bigFile), undefined);

    // Standalone external overlay analyzes text, then disappears on closeOverlay
    idx.openOverlay(outsideFile, "<DEFINE STANDALONE () 1>\n", 1);
    assert.ok(idx.getDocument(outsideFile));
    idx.closeOverlay(outsideFile);
    assert.strictEqual(idx.getDocument(outsideFile), undefined);

    // Nested mdl.project.json never becomes an authorized root
    fs.writeFileSync(path.join(ws, "sub", "mdl.project.json"), JSON.stringify({ schemaVersion: 1 }), "utf8");
    const nestedReload = idx.reloadRootConfig(path.join(ws, "sub"));
    assert.strictEqual(nestedReload.reloaded, false);
    assert.strictEqual(idx.getRoots().length, 1);

    // Stale disk entry pruned on rescan
    const tempDisk = path.join(ws, "ephemeral.mdl");
    fs.writeFileSync(tempDisk, "<DEFINE EPHEM () 1>\n", "utf8");
    idx.upsertDiskFile(tempDisk);
    assert.ok(idx.getDocument(tempDisk));
    fs.unlinkSync(tempDisk);
    idx.indexRoot(ws);
    assert.strictEqual(idx.getDocument(tempDisk), undefined);

    // Reverse dependency tracking
    idx.openOverlay(insideFile, '<FLOAD "my dir/helper.mdl">\n<HELPER-SPACE>\n', 2);
    const affected = idx.getAffectedOpenFiles(spaceFile);
    assert.ok(affected.includes(insideFile));

    // Oversized mdl.project.json rejected cleanly
    const cfgWs = path.join(tmpDir, "oversized-cfg-ws");
    fs.mkdirSync(cfgWs, { recursive: true });
    fs.writeFileSync(
      path.join(cfgWs, "mdl.project.json"),
      " ".repeat(HARD_MAX_CONFIG_BYTES + 100) + "{}",
      "utf8"
    );
    idx.addRoot(cfgWs);
    assert.ok(idx.getRootConfigErrors(cfgWs).length > 0);

    // Async indexing completes cleanly
    const asyncRes = await idx.indexRootAsync(ws);
    assert.strictEqual(asyncRes.aborted, false);
    assert.ok(asyncRes.indexedFiles >= 2);
  });

  it("supports per-root profiles, omitted editor defaults, and MDL-WSP-003 / rule overrides", () => {
    const r1 = path.join(tmpDir, "multi-cfg-1");
    const r2 = path.join(tmpDir, "multi-cfg-2");
    fs.mkdirSync(r1, { recursive: true });
    fs.mkdirSync(r2, { recursive: true });

    fs.writeFileSync(
      path.join(r1, "mdl.project.json"),
      JSON.stringify({ schemaVersion: 1, profile: "mdl-racket", rules: { "MDL-WSP-002": "off" } }),
      "utf8"
    );
    fs.writeFileSync(path.join(r2, "mdl.project.json"), "{ invalid json", "utf8");

    const f1 = path.join(r1, "a.mdl");
    const f2 = path.join(r2, "b.mdl");
    fs.writeFileSync(f1, '!"a\n<FLOAD "missing.mdl">\n', "utf8");
    fs.writeFileSync(f2, '!"a\n', "utf8");

    const idx = new WorkspaceIndex();
    idx.addRoot(r1);
    idx.addRoot(r2);
    idx.indexRoot(r1);
    idx.indexRoot(r2);

    // Omitted editor settings must not override r1's mdl-racket profile
    idx.setRootEditorSettings(r1, {});
    const d1 = idx.getWorkspaceDiagnostics(f1);
    assert.ok(d1.some((d: { code: string }) => d.code === "MDL-CMP-002"));
    assert.strictEqual(d1.some((d: { code: string }) => d.code === "MDL-WSP-002"), false);

    // r2 has invalid mdl.project.json -> MDL-WSP-003 emitted and falls back to historical
    const d2 = idx.getWorkspaceDiagnostics(f2);
    assert.ok(d2.some((d: { code: string }) => d.code === "MDL-WSP-003"));
    assert.strictEqual(d2.some((d: { code: string }) => d.code === "MDL-CMP-002"), false);
  });
});
