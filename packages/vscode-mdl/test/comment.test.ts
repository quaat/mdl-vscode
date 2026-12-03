import * as assert from "node:assert";
import { LineIndex, parse } from "@mdl-tools/syntax";
import { computeObjectCommentEdits, SelectionSpec, TextEditSpec } from "../src/comment-core";

function applyEdits(text: string, edits: TextEditSpec[]): string {
  // Apply from back to front
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = text;
  for (const e of sorted) {
    out = out.slice(0, e.start) + e.newText + out.slice(e.end);
  }
  return out;
}

function toggleOnce(
  text: string,
  sels: Array<{ start: number; end: number }>,
  languageId = "mdl"
): { text: string; errorMessage?: string; infoMessage?: string } {
  const doc = parse(text);
  const idx = new LineIndex(text);
  const specs: SelectionSpec[] = sels.map((s) => {
    const p1 = idx.positionAt(s.start);
    const p2 = idx.positionAt(s.end);
    return {
      start: s.start,
      end: s.end,
      startLine: p1.line,
      endLine: p2.line,
      endCharacter: p2.character,
    };
  });
  const res = computeObjectCommentEdits(doc, idx, specs, languageId);
  return {
    text: applyEdits(text, res.edits),
    errorMessage: res.errorMessage,
    infoMessage: res.infoMessage,
  };
}

describe("Object-Aware Commenting (M1.1)", () => {
  const reversibleCases: Array<[string, string, number]> = [
    ["String object", '"hello\nworld"', 2],
    ["Structured comment", "<DEFINE FOO () 1>", 0],
    ["Multiline structure", "<DEFINE FOO (A)\n  <+ .A 1>>", 0],
    ["Reader-prefixed quote", "'(A B)", 0],
    ["Reader-prefixed #DECL", "#DECL ((X) FIX)", 0],
    ["Escaped ATOM", "A\\!B", 1],
    ["Nested comment prefix", ";<+ 1 2>", 2],
  ];

  for (const [label, input, cursor] of reversibleCases) {
    it(`round-trips 2 toggles byte-for-byte: ${label}`, () => {
      const once = toggleOnce(input, [{ start: cursor, end: cursor }]);
      assert.strictEqual(once.errorMessage, undefined);
      assert.notStrictEqual(once.text, input);
      const twice = toggleOnce(once.text, [{ start: cursor, end: cursor }]);
      assert.strictEqual(twice.errorMessage, undefined);
      assert.strictEqual(twice.text, input);
    });
  }

  it("handles multiple objects on one line (cursor targets only the object under cursor)", () => {
    const src = "<A 1> <B 2>";
    const once = toggleOnce(src, [{ start: 7, end: 7 }]);
    assert.strictEqual(once.text, "<A 1> ;<B 2>");
    const twice = toggleOnce(once.text, [{ start: 7, end: 7 }]);
    assert.strictEqual(twice.text, src);
  });

  it("refuses incomplete source without modifying the document", () => {
    const src = "<DEFINE UNCLOSED ()";
    const res = toggleOnce(src, [{ start: 0, end: 0 }]);
    assert.ok(res.errorMessage);
    assert.strictEqual(res.text, src);
  });

  it("refuses overlapping selections that yield nested targets", () => {
    const src = "<A\n  (B C)>";
    const res = toggleOnce(src, [
      { start: 0, end: 11 },
      { start: 5, end: 10 },
    ]);
    assert.ok(res.errorMessage);
    assert.strictEqual(res.text, src);
  });

  it("refuses partial token slice selections", () => {
    const src = "FOOBAR";
    const res = toggleOnce(src, [{ start: 1, end: 4 }]);
    assert.ok(res.errorMessage);
    assert.strictEqual(res.text, src);
  });

  it("refuses invocation in a non-MDL editor", () => {
    const src = "<A 1>";
    const res = toggleOnce(src, [{ start: 0, end: 0 }], "plaintext");
    assert.ok(res.infoMessage);
    assert.strictEqual(res.text, src);
  });
});
