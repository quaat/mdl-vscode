import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  DEFAULT_PROJECT_CONFIG,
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
});
