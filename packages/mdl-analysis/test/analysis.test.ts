import * as assert from "node:assert";
import {
  analyzeDocument,
  DEFAULT_ANALYSIS_CONFIG,
  getCompletions,
  getHover,
  getSignatureHelp,
  validateConfig,
} from "../src/index";

describe("@mdl-tools/analysis (M2B)", () => {
  it("validates configuration schema and rejects unknown keys or invalid severities", () => {
    const ok = validateConfig({ profile: "mdl-racket", rules: { "MDL-SEM-004": "warning" } });
    assert.strictEqual(ok.valid, true);
    assert.strictEqual(ok.config.profile, "mdl-racket");

    const bad = validateConfig({ profile: "bogus", extra: 1, rules: { X: "fatal" } });
    assert.strictEqual(bad.valid, false);
    assert.strictEqual(bad.errors.length, 3);
  });

  it("positive/negative: MDL-SEM-001, MDL-SEM-002, MDL-SEM-003, MDL-STY-001", () => {
    const bad = analyzeDocument('<DEFINE FOO (X X "BOGUS" 123) <+ .X 1>>', {
      ...DEFAULT_ANALYSIS_CONFIG,
      styleRules: { "MDL-STY-001": "info" },
    });
    const codes = new Set(bad.diagnostics.map((d) => d.code));
    assert.ok(codes.has("MDL-SEM-001"));
    assert.ok(codes.has("MDL-SEM-002"));
    assert.ok(codes.has("MDL-SEM-003"));
    assert.ok(codes.has("MDL-STY-001"));

    const good = analyzeDocument('<DEFINE FOO (X "AUX" Y) #DECL ((X Y) FIX) <+ .X 1>>');
    assert.strictEqual(good.diagnostics.length, 0);
  });

  it("positive/negative: MDL-SEM-004 arity check skips forms with SEGMENT splices", () => {
    const bad = analyzeDocument("<NTH>");
    assert.ok(bad.diagnostics.some((d) => d.code === "MDL-SEM-004"));

    const withSeg = analyzeDocument("<NTH !.ARGS>");
    assert.strictEqual(
      withSeg.diagnostics.some((d) => d.code === "MDL-SEM-004"),
      false
    );
  });

  it("positive/negative: MDL-SEM-005 flags float/string heads but allows FIX (applicable)", () => {
    const badStr = analyzeDocument('<"FOO" 1>');
    assert.ok(badStr.diagnostics.some((d) => d.code === "MDL-SEM-005"));

    const badFloat = analyzeDocument("<1.5 1>");
    assert.ok(badFloat.diagnostics.some((d) => d.code === "MDL-SEM-005"));

    // FIX is applicable in MDL: <1 .L> means <NTH .L 1>
    const validFix = analyzeDocument("<1 .L>");
    assert.strictEqual(
      validFix.diagnostics.some((d) => d.code === "MDL-SEM-005"),
      false
    );
  });

  it("dynamic binding & quoted forms: never reports unresolved names or quoted forms as errors", () => {
    const dyn = analyzeDocument("<+ .UNBOUND-DYNAMIC ,UNKNOWN-GLOBAL>");
    assert.strictEqual(dyn.diagnostics.filter((d) => d.severity === "error").length, 0);

    const quoted = analyzeDocument("'<NTH> <QUOTE <1.5 2>>");
    assert.strictEqual(quoted.diagnostics.length, 0);
  });

  it("OBLIST-qualified atoms preserve rawSpelling, pname, and trailers separately", () => {
    const res = analyzeDocument("<DEFINE FOO!-WORDS (A\\!-B) #DECL ((A\\!-B) FIX) 1>");
    assert.strictEqual(res.symbols[0].pname, "A");
    assert.deepStrictEqual(res.symbols[0].trailers, ["B"]);
    assert.strictEqual(res.symbols[1].pname, "FOO");
    assert.deepStrictEqual(res.symbols[1].trailers, ["WORDS"]);
    assert.strictEqual(res.symbols[1].rawSpelling, "FOO!-WORDS");
  });

  it("reader customization & read-time evaluation: sets flags and downgrades subsequent errors", () => {
    const res = analyzeDocument('<SET READ-TABLE <IVECTOR 256 0>> <NTH> %<+ 1 2>');
    assert.strictEqual(res.readerUncertain, true);
    assert.strictEqual(res.hasReadTimeEvaluation, true);
    assert.ok(res.diagnostics.some((d) => d.code === "MDL-DYN-001"));
    assert.ok(res.diagnostics.some((d) => d.code === "MDL-DYN-002"));
    const arityDiag = res.diagnostics.find((d) => d.code === "MDL-SEM-004");
    assert.strictEqual(arityDiag?.severity, "warning");
  });

  it("mdl-racket profile emits MDL-CMP-002 on D-01/D-03 divergences", () => {
    const res = analyzeDocument('!"a ..X', {
      ...DEFAULT_ANALYSIS_CONFIG,
      profile: "mdl-racket",
    });
    assert.strictEqual(res.diagnostics.filter((d) => d.code === "MDL-CMP-002").length, 2);
  });

  it("provides hover, context-sensitive completions (empty in strings/comments), and CST signature help", () => {
    const src = '<DEFINE ADD1 (X) #DECL ((X) FIX) <+ .X 1>>\n"in string"\n; <comment>\n';
    const res = analyzeDocument(src);

    const hover = getHover(res, src.indexOf("DEFINE"));
    assert.ok(hover?.markdown.includes("FSUBR"));
    assert.ok(hover?.markdown.includes("Manual §"));

    assert.strictEqual(getCompletions(res, src.indexOf("string")).length, 0);
    assert.strictEqual(getCompletions(res, src.indexOf("comment")).length, 0);

    const dotOffset = src.indexOf(".X") + 1;
    const localComps = getCompletions(res, dotOffset);
    assert.ok(localComps.some((c) => c.label === "X" && c.kind === "variable"));

    const sig = getSignatureHelp(res, src.indexOf(" 1>>") + 1);
    assert.ok(sig);
    assert.ok(sig.label.startsWith("+"));
    assert.strictEqual(sig.activeParameter, 0);
  });

  it("review regressions: GDECL/MANIFEST, quoted default params, Typed/QUOTE dyn checks, ..1, PUT ,READ-TABLE, OBLIST trailers, .F completion", () => {
    // #1: GDECL / MANIFEST type specs are not evaluated calls
    const gdecl = analyzeDocument("<GDECL (X) <FIX>> <MANIFEST Y <ATOM>>");
    assert.strictEqual(gdecl.diagnostics.length, 0);

    // #2: Quoted parameters with default values ('A 1)
    const qparam = analyzeDocument('<DEFINE FOO ("OPT" (\'A 1)) #DECL ((A) FIX) .A>');
    assert.strictEqual(qparam.diagnostics.length, 0);

    // #4: Typed and <QUOTE ...> still surface MDL-DYN-001 and MDL-CMP-002
    const dynInDecl = analyzeDocument('#DECL ((X) %<FOO>) <QUOTE %<BAR>> <QUOTE !"a>', {
      ...DEFAULT_ANALYSIS_CONFIG,
      profile: "mdl-racket",
    });
    assert.strictEqual(dynInDecl.diagnostics.filter((d) => d.code === "MDL-DYN-001").length, 2);
    assert.strictEqual(dynInDecl.diagnostics.filter((d) => d.code === "MDL-CMP-002").length, 1);

    // #5: ..1 (D-03) and <PUT ,READ-TABLE ...>
    const d03Num = analyzeDocument("..1 <PUT ,READ-TABLE 1 2>", {
      ...DEFAULT_ANALYSIS_CONFIG,
      profile: "mdl-racket",
    });
    assert.ok(d03Num.diagnostics.some((d) => d.code === "MDL-CMP-002"));
    assert.strictEqual(d03Num.readerUncertain, true);
    assert.ok(d03Num.diagnostics.some((d) => d.code === "MDL-DYN-002"));

    // #6: OBLIST trailer isolation in params, special forms, and hover
    const oblistParams = analyzeDocument("<DEFINE FOO (X!-OB1 X!-OB2) #DECL ((X!-OB1 X!-OB2) FIX) <QUOTE!-MYOB <NTH>>>");
    assert.strictEqual(oblistParams.diagnostics.some((d) => d.code === "MDL-SEM-002"), false);
    assert.ok(oblistParams.diagnostics.some((d) => d.code === "MDL-SEM-004"));
    const hoverTxt = '<PUT!-MYOB 1 2>';
    const hoverRes = analyzeDocument(hoverTxt);
    assert.strictEqual(getHover(hoverRes, 2), undefined);

    // #7: Completion after typing .X (on atom immediately after .)
    const compSrc = "<DEFINE FOO (XY) #DECL ((XY) FIX) .X>";
    const compRes = analyzeDocument(compSrc);
    const comps = getCompletions(compRes, compSrc.indexOf(".X") + 2);
    assert.ok(comps.some((c) => c.label === "XY" && c.kind === "variable"));
    assert.strictEqual(comps.some((c) => c.label === "DEFINE"), false);
  });
});
