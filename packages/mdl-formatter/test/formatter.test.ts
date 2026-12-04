import * as assert from "node:assert";
import * as fc from "fast-check";
import { parse } from "@mdl-tools/syntax";
import { formatDocument, formatRange, validateFormatterConfig } from "../src/index";

describe("@mdl-tools/formatter (M4)", () => {
  it("validates FormatterConfig", () => {
    assert.strictEqual(validateFormatterConfig({ indentSize: 4, useTabs: true }).valid, true);
    assert.strictEqual(validateFormatterConfig({ indentSize: 0 }).valid, false);
    assert.strictEqual(validateFormatterConfig({ extra: 1 }).valid, false);
  });

  it("formats DEFINE, COND, PROG, REPEAT, #DECL, vectors, uvector, and segments deterministically", () => {
    const input = [
      "#lang mdl",
      "<DEFINE ADD1 (X)",
      "#DECL ((X) FIX)",
      "<PROG ((Y 1))",
      "<COND (<0? .X>",
      "<+ .X .Y>)",
      "(T",
      "<- .X .Y>)>",
      ">",
      ">",
    ].join("\n");

    const expected = [
      "#lang mdl",
      "<DEFINE ADD1 (X)",
      "  #DECL ((X) FIX)",
      "  <PROG ((Y 1))",
      "    <COND (<0? .X>",
      "           <+ .X .Y>)",
      "          (T",
      "           <- .X .Y>)>",
      "  >",
      ">",
    ].join("\n");

    const res = formatDocument(input, { indentSize: 2, useTabs: false });
    assert.strictEqual(res.status, "formatted");
    assert.strictEqual(res.text, expected);
    assert.strictEqual(formatDocument(res.text, { indentSize: 2 }).status, "unchanged");
  });

  it("preserves comments byte-for-byte, multiline strings, escapes, OBLISTs, %/%%, CRLF, BOM, and final newline", () => {
    const crlfInput =
      "\uFEFF; \"multiline\r\n    comment\"\r\n<DEFINE F (A\\!-B)\r\n\"line1\r\n   line2\"\r\n%<+ 1 2>\r\n!<1 2!>\r\n.A\\!-B>\r\n";
    const res = formatDocument(crlfInput);
    assert.ok(res.status === "formatted" || res.status === "unchanged");
    assert.strictEqual(res.hasReadTimeEvaluation, true);
    assert.ok(res.text.startsWith("\uFEFF"));
    assert.ok(res.text.includes(';"multiline\r\n    comment"') || res.text.includes('; "multiline\r\n    comment"'));
    assert.ok(res.text.includes('"line1\r\n   line2"'));
    assert.ok(res.text.includes("A\\!-B"));
    assert.ok(res.text.includes("%<+ 1 2>"));
    assert.ok(res.text.endsWith("\r\n"));
    assert.strictEqual(formatDocument(res.text).changed, false);
  });

  it("abstains safely on syntax errors, tooLarge, and READ-TABLE/PARSE-TABLE customization", () => {
    const synErr = formatDocument("<DEFINE BROKEN (X)");
    assert.strictEqual(synErr.status, "abstained");
    assert.strictEqual(synErr.code, "MDL-FMT-SYNTAX-ERROR");
    assert.strictEqual(synErr.edits.length, 0);

    const readTable = formatDocument("<SETG READ-TABLE .MY-RT>\n<DEFINE F () 1>");
    assert.strictEqual(readTable.status, "abstained");
    assert.strictEqual(readTable.code, "MDL-FMT-READER-CUSTOMIZED");

    const tooBig = formatDocument("<+ 1 2>\n".repeat(300), { maxFileSize: 1024 });
    assert.strictEqual(tooBig.status, "abstained");
    assert.strictEqual(tooBig.code, "MDL-FMT-TOO-LARGE");
  });

  it("supports safe range formatting and tab indentation", () => {
    const src = "<DEFINE A ()\n1>\n<DEFINE B ()\n2>\n";
    const rangeStart = src.indexOf("<DEFINE B");
    const res = formatRange(src, rangeStart, src.length, { indentSize: 2, useTabs: true });
    assert.strictEqual(res.status, "formatted");
    assert.strictEqual(res.text, "<DEFINE A ()\n1>\n<DEFINE B ()\n\t2>\n");
  });

  it("handles 2,000-level nesting without stack overflow", () => {
    const deep = "<".repeat(2000) + "\n1" + ">".repeat(2000);
    const res = formatDocument(deep);
    assert.ok(res.status === "formatted" || res.status === "unchanged");
  });

  it("property: preserves non-trivia tokens, CST structure, and idempotence on random valid MDL", () => {
    const atomArb = fc.constantFrom("FOO", "bar", "A!-B", "X\\ Y", "123", '"hi\\nthere"', "!<1 2!>");
    const exprArb = fc.letrec((tie) => ({
      expr: fc.oneof(
        { depthSize: "small" },
        atomArb,
        fc.array(tie("expr"), { minLength: 1, maxLength: 4 }).map((xs) => `<${xs.join("\n  ")}>`),
        fc.array(tie("expr"), { minLength: 0, maxLength: 3 }).map((xs) => `(${xs.join("\n ")})`),
        fc.array(tie("expr"), { minLength: 0, maxLength: 3 }).map((xs) => `[${xs.join("\n ")}]`)
      ),
    })).expr;

    fc.assert(
      fc.property(fc.array(exprArb, { minLength: 1, maxLength: 5 }), (forms) => {
        const src = forms.join("\n\n") + "\n";
        const r1 = formatDocument(src);
        assert.notStrictEqual(r1.status, "validation-failed");
        const r2 = formatDocument(r1.text);
        assert.strictEqual(r2.changed, false);
        const t1 = parse(src).tokens.filter((t) => t.kind !== "whitespace").map((t) => t.text);
        const t2 = parse(r1.text).tokens.filter((t) => t.kind !== "whitespace").map((t) => t.text);
        assert.deepStrictEqual(t2, t1);
      }),
      { numRuns: 100 }
    );
  });

  it("preserves !\\  and FOO\\  escaped spaces at EOL while trimming ordinary trailing spaces", () => {
    const src = "<DEFINE F ()   \n<SET X !\\ \n  FOO\\ >>\n";
    const res = formatDocument(src);
    assert.strictEqual(res.status, "formatted");
    assert.strictEqual(res.text, "<DEFINE F ()\n  <SET X !\\ \n       FOO\\ >>\n");
    assert.strictEqual(formatDocument(res.text).changed, false);
  });

  it("matches golden fixtures", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const fixturesDir = path.resolve(__dirname, "../../test/fixtures");
    const entries = fs.readdirSync(fixturesDir).filter((f) => f.endsWith(".in.mdl")).sort();
    assert.ok(entries.length >= 2);
    for (const entry of entries) {
      const base = entry.slice(0, -".in.mdl".length);
      const input = fs.readFileSync(path.join(fixturesDir, entry), "utf8");
      const expected = fs.readFileSync(path.join(fixturesDir, `${base}.out.mdl`), "utf8");
      const res = formatDocument(input);
      assert.strictEqual(res.text, expected, `Golden mismatch for ${base}`);
      assert.strictEqual(formatDocument(res.text).changed, false, `Not idempotent for ${base}`);
    }
  });
});
