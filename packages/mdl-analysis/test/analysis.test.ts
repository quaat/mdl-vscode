import * as assert from "node:assert";
import { MdlRegistry } from "@mdl-tools/registry";
import {
  analyzeDocument,
  DEFAULT_ANALYSIS_CONFIG,
  getCompletions,
  getHover,
  getSignatureHelp,
  validateConfig,
} from "../src/index";

describe("@mdl-tools/analysis (M2B / M2.1)", () => {
  it("validates configuration schema, known rule IDs, and rejects prototype keys", () => {
    const ok = validateConfig({ profile: "mdl-racket", rules: { "MDL-SEM-004": "warning" } });
    assert.strictEqual(ok.valid, true);
    assert.strictEqual(ok.config.profile, "mdl-racket");

    const bad = validateConfig({ profile: "bogus", extra: 1, rules: { X: "fatal" } });
    assert.strictEqual(bad.valid, false);
    assert.ok(bad.errors.length >= 3);

    const unknownRule = validateConfig({ rules: { "MDL-FAKE-999": "error" } });
    assert.strictEqual(unknownRule.valid, false);
    assert.ok(unknownRule.errors.some((e) => e.includes("Unknown rule ID")));

    const protoCfg = validateConfig(JSON.parse('{"rules":{"__proto__":"error","constructor":"warning"}}'));
    assert.strictEqual(protoCfg.valid, false);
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

  it("enforces strictly case-sensitive semantic resolution (DEFINE/define/Define, NTH/nth, FIX/fix)", () => {
    // Lowercase define, nth, #decl, fix must NOT match uppercase DEFINE, NTH, #DECL, FIX
    const lower = analyzeDocument("<define foo (x) <nth>>");
    assert.strictEqual(lower.symbols.length, 0);
    assert.strictEqual(lower.diagnostics.some((d) => d.code === "MDL-SEM-004"), false);
    assert.strictEqual(getHover(lower, 2), undefined);

    const mixed = analyzeDocument("<Define Foo (x) <Nth>>");
    assert.strictEqual(mixed.symbols.length, 0);
    assert.strictEqual(mixed.diagnostics.some((d) => d.code === "MDL-SEM-004"), false);

    // Lowercase #fix does not resolve to predefined FIX type
    const lowerType = analyzeDocument("#fix 1");
    assert.strictEqual(getHover(lowerType, 1), undefined);

    // Uppercase DEFINE and NTH resolve properly
    const upper = analyzeDocument("<DEFINE FOO (X) <NTH>>");
    assert.strictEqual(upper.symbols.some((s) => s.pname === "FOO" && s.kind === "function"), true);
    const arity = upper.diagnostics.find((d) => d.code === "MDL-SEM-004");
    assert.ok(arity);
    assert.strictEqual(arity.severity, "warning");
    assert.strictEqual(arity.certainty, "likely");

    // Case-sensitive OBLIST qualifiers and escapes
    const oblistCase = analyzeDocument("<DEFINE FOO (X!-ob X!-OB) #DECL ((X!-ob X!-OB) FIX) 1>");
    assert.strictEqual(oblistCase.diagnostics.some((d) => d.code === "MDL-SEM-002"), false);

    // ROOT-qualified <NTH!-> checks arity, order-independent redefinition & APPLYTYPE, and COND predicate isConditional
    const rootNth = analyzeDocument("<NTH!->");
    assert.ok(rootNth.diagnostics.some((d) => d.code === "MDL-SEM-004"));

    const orderIndep = analyzeDocument('<DEFINE FOO () <NTH 1> <"BAR" 1>> <DEFINE NTH (X) #DECL ((X) ANY) .X> <APPLYTYPE STRING ,NTH>');
    assert.strictEqual(orderIndep.diagnostics.some((d) => d.code === "MDL-SEM-004"), false);
    assert.strictEqual(orderIndep.diagnostics.some((d) => d.code === "MDL-SEM-005"), false);

    const condFload = analyzeDocument('<COND (.X 1) (<FLOAD "b.mdl"> 2)>');
    assert.strictEqual(condFload.documentIndex.floadCalls[0]?.isConditional, true);
  });

  it("conservative arity & applicability: rebound names, SEGMENT, APPLYTYPE/EVALTYPE", () => {
    const bad = analyzeDocument("<NTH>");
    const arity = bad.diagnostics.find((d) => d.code === "MDL-SEM-004");
    assert.ok(arity);
    assert.strictEqual(arity.severity, "warning");
    assert.strictEqual(arity.certainty, "likely");

    const withSeg = analyzeDocument("<NTH !.ARGS>");
    assert.strictEqual(withSeg.diagnostics.some((d) => d.code === "MDL-SEM-004"), false);

    // Rebinding NTH suppresses conservative MDL-SEM-004
    const rebound = analyzeDocument("<DEFINE NTH (X) #DECL ((X) ANY) .X> <NTH 1>");
    assert.strictEqual(rebound.diagnostics.some((d) => d.code === "MDL-SEM-004"), false);

    const setgRebound = analyzeDocument("<SETG NTH ,+> <NTH>");
    assert.strictEqual(setgRebound.diagnostics.some((d) => d.code === "MDL-SEM-004"), false);

    // Non-applicable literal heads are warnings (likely), suppressed after APPLYTYPE/EVALTYPE
    const badStr = analyzeDocument('<"FOO" 1>');
    const litDiag = badStr.diagnostics.find((d) => d.code === "MDL-SEM-005");
    assert.ok(litDiag);
    assert.strictEqual(litDiag.severity, "warning");
    assert.strictEqual(litDiag.certainty, "likely");

    const customized = analyzeDocument('<APPLYTYPE STRING ,NTH> <"FOO" 1>');
    assert.strictEqual(customized.diagnostics.some((d) => d.code === "MDL-SEM-005"), false);

    // FIX is applicable in MDL: <1 .L> means <NTH .L 1>
    const validFix = analyzeDocument("<1 .L>");
    assert.strictEqual(validFix.diagnostics.some((d) => d.code === "MDL-SEM-005"), false);
  });

  it("explicit evaluation contexts: executable-looking data in QUOTE/DECL/Typed is not evaluated", () => {
    const dyn = analyzeDocument("<+ .UNBOUND-DYNAMIC ,UNKNOWN-GLOBAL>");
    assert.strictEqual(dyn.diagnostics.filter((d) => d.severity === "error").length, 0);

    const quoted = analyzeDocument("'<NTH> <QUOTE <1.5 2>> #LIST (<NTH>)");
    assert.strictEqual(quoted.diagnostics.length, 0);

    // Default expression in optional param IS evaluated
    const defaultEval = analyzeDocument('<DEFINE FOO ("OPT" (X <NTH>)) #DECL ((X) ANY) .X>');
    assert.ok(defaultEval.diagnostics.some((d) => d.code === "MDL-SEM-004"));
  });

  it("handles prototype-property atom spellings and malformed registries safely", () => {
    const protoSrc =
      "<DEFINE constructor (toString __proto__ hasOwnProperty) #DECL ((toString __proto__ hasOwnProperty) ANY) <toString .__proto__ .hasOwnProperty>>";
    const protoAtoms = analyzeDocument(protoSrc);
    assert.strictEqual(protoAtoms.diagnostics.length, 0);
    assert.ok(protoAtoms.symbols.some((s) => s.pname === "constructor" && s.kind === "function"));
    assert.ok(protoAtoms.symbols.some((s) => s.pname === "__proto__" && s.kind === "local"));

    // Hover & completion on __proto__ / constructor do not throw or return Object.prototype methods
    const h = getHover(protoAtoms, protoSrc.indexOf("toString"));
    assert.ok(h && h.markdown.includes("toString"));
    const comps = getCompletions(protoAtoms, protoSrc.indexOf(".hasOwnProperty") + 1);
    assert.ok(comps.some((c) => c.label === "__proto__"));

    // Malformed registry does not crash analyzer or providers
    const malformed = {} as unknown as MdlRegistry;
    const res = analyzeDocument("<DEFINE FOO (X) <+ .X 1>>", DEFAULT_ANALYSIS_CONFIG, malformed);
    assert.ok(res.symbols.length >= 2);
    assert.doesNotThrow(() => getHover(res, 2, malformed));
    assert.doesNotThrow(() => getCompletions(res, 18, malformed));
    assert.doesNotThrow(() => getSignatureHelp(res, 18, malformed));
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
    // Arity check skipped when readerUncertain is true
    assert.strictEqual(res.diagnostics.some((d) => d.code === "MDL-SEM-004"), false);
  });

  it("mdl-racket profile emits MDL-CMP-002 on D-01/D-03 divergences", () => {
    const res = analyzeDocument('!"a ..X', {
      ...DEFAULT_ANALYSIS_CONFIG,
      profile: "mdl-racket",
    });
    assert.strictEqual(res.diagnostics.filter((d) => d.code === "MDL-CMP-002").length, 2);
  });

  it("provides hover, context-sensitive completions (empty in strings/comments), CST signature help, and DocumentIndex", () => {
    const src = '<DEFINE ADD1 (X "AUX" (Y 1)) #DECL ((X Y) FIX) <+ .X .Y>>\n<FLOAD "defs.mud">\n"in string"\n; <comment>\n';
    const res = analyzeDocument(src);

    const hover = getHover(res, src.indexOf("DEFINE"));
    assert.ok(hover?.markdown.includes("FSUBR"));
    assert.ok(hover?.markdown.includes("Manual §"));

    assert.strictEqual(getCompletions(res, src.indexOf("string")).length, 0);
    assert.strictEqual(getCompletions(res, src.indexOf("comment")).length, 0);

    const dotOffset = src.indexOf(".X") + 1;
    const localComps = getCompletions(res, dotOffset);
    assert.ok(localComps.some((c) => c.label === "X" && c.kind === "variable"));

    const sig = getSignatureHelp(res, src.indexOf(" .Y>>") + 1);
    assert.ok(sig);
    assert.ok(sig.label.startsWith("+"));
    assert.strictEqual(sig.activeParameter, 0);

    // DocumentIndex captures bindingRegions, exact param ranges, and floadCalls
    assert.strictEqual(res.documentIndex.bindingRegions.length, 1);
    assert.strictEqual(res.documentIndex.bindingRegions[0].params.length, 2);
    assert.strictEqual(res.documentIndex.bindingRegions[0].params[0].kind, "required");
    assert.strictEqual(res.documentIndex.bindingRegions[0].params[1].kind, "aux");
    assert.strictEqual(res.documentIndex.floadCalls.length, 1);
    assert.strictEqual(res.documentIndex.floadCalls[0].literalPath, "defs.mud");
  });

  it("review regressions: GDECL/MANIFEST, quoted default params, Typed/QUOTE dyn checks, ..1, PUT ,READ-TABLE, OBLIST trailers, .F completion", () => {
    const gdecl = analyzeDocument("<GDECL (X) <FIX>> <MANIFEST Y <ATOM>>");
    assert.strictEqual(gdecl.diagnostics.length, 0);

    const qparam = analyzeDocument('<DEFINE FOO ("OPT" (\'A 1)) #DECL ((A) FIX) .A>');
    assert.strictEqual(qparam.diagnostics.length, 0);

    const dynInDecl = analyzeDocument('#DECL ((X) %<FOO>) <QUOTE %<BAR>> <QUOTE !"a>', {
      ...DEFAULT_ANALYSIS_CONFIG,
      profile: "mdl-racket",
    });
    assert.strictEqual(dynInDecl.diagnostics.filter((d) => d.code === "MDL-DYN-001").length, 2);
    assert.strictEqual(dynInDecl.diagnostics.filter((d) => d.code === "MDL-CMP-002").length, 1);

    const d03Num = analyzeDocument("..1 <PUT ,READ-TABLE 1 2>", {
      ...DEFAULT_ANALYSIS_CONFIG,
      profile: "mdl-racket",
    });
    assert.ok(d03Num.diagnostics.some((d) => d.code === "MDL-CMP-002"));
    assert.strictEqual(d03Num.readerUncertain, true);
    assert.ok(d03Num.diagnostics.some((d) => d.code === "MDL-DYN-002"));

    const oblistParams = analyzeDocument("<DEFINE FOO (X!-OB1 X!-OB2) #DECL ((X!-OB1 X!-OB2) FIX) <QUOTE!-MYOB <NTH>>>");
    assert.strictEqual(oblistParams.diagnostics.some((d) => d.code === "MDL-SEM-002"), false);
    assert.ok(oblistParams.diagnostics.some((d) => d.code === "MDL-SEM-004"));
    const hoverTxt = '<PUT!-MYOB 1 2>';
    const hoverRes = analyzeDocument(hoverTxt);
    assert.strictEqual(getHover(hoverRes, 2), undefined);

    const compSrc = "<DEFINE FOO (XY) #DECL ((XY) FIX) .X>";
    const compRes = analyzeDocument(compSrc);
    const comps = getCompletions(compRes, compSrc.indexOf(".X") + 2);
    assert.ok(comps.some((c) => c.label === "XY" && c.kind === "variable"));
    assert.strictEqual(comps.some((c) => c.label === "DEFINE"), false);
  });

  it("validatePartialConfig preserves omitted fields and recognizes MDL-WSP-* rules", () => {
    const { KNOWN_RULE_IDS, validatePartialConfig } = require("../src/index");
    assert.ok(KNOWN_RULE_IDS.has("MDL-WSP-001"));
    assert.ok(KNOWN_RULE_IDS.has("MDL-WSP-002"));
    assert.ok(KNOWN_RULE_IDS.has("MDL-WSP-003"));

    const empty = validatePartialConfig({});
    assert.strictEqual(empty.valid, true);
    assert.strictEqual(empty.config.profile, undefined);
    assert.strictEqual(empty.config.rules, undefined);
    assert.strictEqual(empty.config.maxFileSize, undefined);

    const partial = validatePartialConfig({ rules: { "MDL-WSP-002": "off" } });
    assert.strictEqual(partial.valid, true);
    assert.strictEqual(partial.config.profile, undefined);
    assert.strictEqual(partial.config.rules?.["MDL-WSP-002"], "off");
  });
});
