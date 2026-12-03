import * as assert from "assert";
import { parse, toRacketAst, LineIndex, nodeAt, innermostOpenContainerAt } from "../src/index";

function concatCstText(text: string): string {
  const doc = parse(text);
  // Verify token concatenation is lossless
  return doc.tokens.map((t) => t.text).join("");
}

describe("MDL CST Parser (traceability & error tolerance)", () => {
  it("ST-03/ST-04: parses object comments and nested comments", () => {
    const doc = parse("; <DEFINE FOO () 1>\n; ; inner outer\n42");
    assert.strictEqual(doc.diagnostics.length, 0);
    assert.strictEqual(doc.children.length, 3);
    assert.strictEqual(doc.children[0].kind, "Comment");
    assert.strictEqual(doc.children[1].kind, "Comment");
    assert.strictEqual(doc.children[2].kind, "Number");
  });

  it("ST-15..ST-22: parses LIST, VECTOR, UVECTOR, FORM, empty FORM, TEMPLATE, BYTES, SEGMENT", () => {
    const src = '(1 2) [3 4] ![5 6!] <> {A B} #3 {4 1 7} !<F .X!> !.Y !,Z';
    const doc = parse(src);
    assert.strictEqual(doc.diagnostics.length, 0);
    assert.deepStrictEqual(
      doc.children.map((c) => c.kind),
      ["List", "Vector", "UVector", "Form", "Template", "Typed", "Segment", "Segment", "Segment"]
    );
    assert.strictEqual(concatCstText(src), src);
  });

  it("ST-23..ST-29: parses ..X, ,.X, 'X, #type obj, #FALSE (), #DECL, % and %%", () => {
    const src = "..X ,.Y 'Z #LIST (1) #FALSE () #DECL ((X) FIX) %<+ 1 2> %%<SET A 1>";
    const doc = parse(src);
    assert.strictEqual(doc.diagnostics.length, 0);
    assert.strictEqual(doc.hasReadTimeEvaluation, true);
    assert.strictEqual(doc.children[0].kind, "LVal");
    assert.strictEqual(doc.children[1].kind, "GVal");
    assert.strictEqual(doc.children[2].kind, "Quote");
    assert.strictEqual(doc.children[3].kind, "Typed");
    assert.strictEqual(doc.children[4].kind, "Typed");
    assert.strictEqual(doc.children[5].kind, "Typed");
    assert.strictEqual(doc.children[6].kind, "ReadMacro");
    assert.strictEqual(doc.children[7].kind, "ReadMacro");
  });

  it("recovers from unclosed containers, stray closers, and dangling prefixes", () => {
    const doc = parse("<DEFINE FOO (A B\n> ) '");
    assert.ok(doc.diagnostics.some((d) => d.code === "MDL-SYN-002"));
    assert.ok(doc.diagnostics.some((d) => d.code === "MDL-SYN-003"));
    assert.ok(doc.diagnostics.some((d) => d.code === "MDL-SYN-004"));
  });

  it("warns on !> closing non-segment FORM (MDL-SYN-006) and !] closing [ (MDL-SYN-007)", () => {
    const doc = parse("<FOO!> [1 2!]");
    assert.ok(doc.diagnostics.some((d) => d.code === "MDL-SYN-006"));
    assert.ok(doc.diagnostics.some((d) => d.code === "MDL-SYN-007"));
  });

  it("provides LineIndex, nodeAt, and innermostOpenContainerAt", () => {
    const src = "<DEFINE FOO (A\n  B";
    const doc = parse(src);
    const idx = new LineIndex(src);
    assert.deepStrictEqual(idx.positionAt(src.indexOf("B")), { line: 1, character: 2 });
    const inner = innermostOpenContainerAt(doc, src.length);
    assert.strictEqual(inner?.kind, "List");
    const leaf = nodeAt(doc, src.indexOf("FOO"));
    assert.strictEqual(leaf?.kind, "Atom");
  });

  it("projects Racket AST with documented divergences and records divergenceSites", () => {
    const r = toRacketAst(parse("#DECL #DECL ((X) FIX) #LIST (1)"));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.nodes[0].kind, "decl");
    assert.strictEqual(r.nodes[1].kind, "atom");
    assert.strictEqual(r.nodes[1].value, "#LIST");

    const d03 = toRacketAst(parse("\n  ..X"));
    assert.strictEqual(d03.ok, true);
    assert.ok(d03.divergenceSites.some((s) => s.id === "D-03" && s.line === 2));

    // Review findings #1, #2, #3, #6
    assert.strictEqual(toRacketAst(parse(". X")).ok, false);
    assert.strictEqual(toRacketAst(parse(".(X)")).ok, false);
    const d03num = toRacketAst(parse("..5"));
    assert.strictEqual(d03num.ok, true);
    assert.ok(d03num.divergenceSites.some((s) => s.id === "D-03" && s.line === 1));

    const gvalNum = toRacketAst(parse(",123"));
    assert.strictEqual(gvalNum.nodes[0].kind, "global");
    assert.strictEqual(gvalNum.nodes[0].value, "123");

    const gvalWs = toRacketAst(parse(", FOO"));
    assert.strictEqual(gvalWs.nodes[0].kind, "global");
    assert.deepStrictEqual(gvalWs.nodes[0].value, { kind: "atom", value: "FOO", line: 1, column: 3 });

    const wordDot = toRacketAst(parse("#WORD .5"));
    assert.strictEqual(wordDot.nodes.length, 2);
    assert.strictEqual(wordDot.nodes[0].value, "#WORD");
    assert.strictEqual(wordDot.nodes[1].value, ".5");

    assert.strictEqual(toRacketAst(parse("#DECL FOO")).ok, false);

    // Deeply nested toRacketAst must not overflow the JS call stack
    const deep = "(".repeat(6000) + "1" + ")".repeat(6000);
    const deepAst = toRacketAst(parse(deep));
    assert.strictEqual(deepAst.ok, true);
  });
});
