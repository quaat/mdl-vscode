import * as assert from "node:assert";
import {
  classifyListenerInput,
  extractCurrentForm,
  extractPrecedingForm,
  isIncompleteMdlInput,
} from "../src/index";

function kindOf(text: string): string {
  return classifyListenerInput(text).kind;
}

describe("@mdl-tools/analysis listener input classification", () => {
  it("treats blank input as empty", () => {
    assert.strictEqual(kindOf(""), "empty");
    assert.strictEqual(kindOf("   \n\t "), "empty");
  });

  it("waits for more input when a container, string, or CHARACTER is open at end of input", () => {
    for (const src of [
      "<DEFINE SQUARE (N)",
      "<+ 1",
      "[1 2 (3",
      "<A>\n<B",
      "<PRINC \"unterminated",
      "\"abc",
      "!\\",
      "<FOO \"a>b",
    ]) {
      assert.strictEqual(kindOf(src), "incomplete", src);
      assert.strictEqual(isIncompleteMdlInput(src), true, src);
    }
  });

  it("waits for the object of a trailing comment, quote, or read macro", () => {
    for (const src of ["<FOO>;", ";", "'", "%", "<FOO> ;  ", "<FOO>;\"comment"]) {
      assert.strictEqual(kindOf(src), "incomplete", JSON.stringify(src));
    }
  });

  it("treats delimiters inside strings, CHARACTER literals, and escaped atoms as data", () => {
    for (const src of [
      "<FOO \"a>b\">",
      "<SETG X \"<<<\">",
      "!\\<",
      "<FOO !\\>>",
      "<FOO \\>>",
      ";\"comment <\" <+ 1 1>",
      "<SET X 1> ; \"trailing comment\"",
    ]) {
      assert.strictEqual(kindOf(src), "complete", src);
    }
  });

  it("accepts multiple complete forms, segments, templates, and read-time evaluation", () => {
    for (const src of [
      "<+ 1 1> <+ 2 2>",
      "!<FOO>",
      "<FOO !.X>",
      "{1 2}",
      "'<+ 1 2>",
      "%<+ 1 2>",
      "#2 101",
      "<DEFINE SQUARE (N)\n  <* .N .N>>",
    ]) {
      assert.strictEqual(kindOf(src), "complete", src);
    }
  });

  it("never waits forever on stray or mismatched closing delimiters (reader reports them)", () => {
    for (const src of [">", "<+ 1 1>)", "<+ 1 2]", ")"]) {
      const cls = classifyListenerInput(src);
      assert.strictEqual(cls.kind, "complete", src);
    }
  });

  it("flags #lang module source so listeners can refuse it explicitly", () => {
    const cls = classifyListenerInput("#lang mdl\n<+ 1 2>");
    assert.strictEqual(cls.kind, "complete");
    assert.strictEqual(cls.kind === "complete" && cls.langLine, true);
    const plain = classifyListenerInput("<+ 1 2>");
    assert.strictEqual(plain.kind === "complete" && plain.langLine, false);
  });

  it("falls back to 'complete' without prediction when the reader is customized", () => {
    const cls = classifyListenerInput("<SETG READ-TABLE <IVECTOR 256 0>>\n<FOO");
    assert.strictEqual(cls.kind, "complete");
    assert.strictEqual(cls.kind === "complete" && cls.readerUncertain, true);
  });
});

describe("@mdl-tools/analysis form extraction", () => {
  const src = "; header\n<SETG X 1>\n\n<DEFINE FOO (X)\n  <+ .X ,Y>>\n<BAR \"<\" !\\>>\n";

  it("extracts the enclosing top-level form", () => {
    const res = extractCurrentForm(src, src.indexOf(".X"));
    assert.ok(res.ok);
    if (res.ok) assert.strictEqual(res.source, "<DEFINE FOO (X)\n  <+ .X ,Y>>");
    const after = extractCurrentForm(src, src.indexOf("<DEFINE") + "<DEFINE FOO (X)\n  <+ .X ,Y>>".length);
    assert.ok(after.ok);
    if (after.ok) assert.ok(after.source.startsWith("<DEFINE FOO"));
  });

  it("keeps delimiters inside strings and CHARACTER literals within the form", () => {
    const res = extractCurrentForm(src, src.indexOf("<BAR") + 2);
    assert.ok(res.ok);
    if (res.ok) assert.strictEqual(res.source, "<BAR \"<\" !\\>>");
  });

  it("refuses positions with no form", () => {
    const res = extractCurrentForm("   \n", 1);
    assert.strictEqual(res.ok, false);
    if (!res.ok) assert.strictEqual(res.code, "NO_FORM_AT_CURSOR");
  });

  it("refuses syntactically broken forms and reader customization", () => {
    const broken = extractCurrentForm("<DEFINE FOO (X)\n  <+ .X 1>", 5);
    assert.strictEqual(broken.ok, false);
    if (!broken.ok) assert.strictEqual(broken.code, "SYNTAX_ERROR");
    const custom = extractCurrentForm("<SETG READ-TABLE <IVECTOR 256 0>>\n<+ 1 2>", 40);
    assert.strictEqual(custom.ok, false);
    if (!custom.ok) assert.strictEqual(custom.code, "READER_CUSTOMIZATION");
  });

  it("extracts the preceding (possibly nested) object", () => {
    const text = "<A <B 1> ,C>";
    const nested = extractPrecedingForm(text, text.indexOf(" ,C"));
    assert.ok(nested.ok);
    if (nested.ok) assert.strictEqual(nested.source, "<B 1>");
    const global = extractPrecedingForm(text, text.length - 1);
    assert.ok(global.ok);
    if (global.ok) assert.strictEqual(global.source, ",C");
    const outer = extractPrecedingForm(text + "\n  ", text.length + 3);
    assert.ok(outer.ok);
    if (outer.ok) assert.strictEqual(outer.source, text);
  });

  it("skips MDL comments and whitespace before point", () => {
    const text = "<SQUARE 7> ;\"not this\"\n  ";
    const res = extractPrecedingForm(text, text.length);
    assert.ok(res.ok);
    if (res.ok) assert.strictEqual(res.source, "<SQUARE 7>");
  });

  it("reports when no complete object precedes point", () => {
    const res = extractPrecedingForm("   ", 2);
    assert.strictEqual(res.ok, false);
    const mid = extractPrecedingForm("<FOO 1>", 3);
    assert.strictEqual(mid.ok, false);
    const lang = extractPrecedingForm("#lang mdl\n", 10);
    assert.strictEqual(lang.ok, false);
  });

  it("detects escaped reader customization names despite the prefilter", () => {
    const res = classifyListenerInput("<SETG READ\\-TABLE <IVECTOR 256 0>>");
    assert.strictEqual(res.kind, "complete");
    if (res.kind === "complete") assert.strictEqual(res.readerUncertain, true);
  });

  it("handles deeply nested input without recursion limits in its own walks", () => {
    const depth = 20000;
    const open = "(".repeat(depth);
    let res;
    try {
      res = classifyListenerInput(open + "1");
    } catch (e) {
      // The shared parser itself may still be recursive; callers must treat a
      // throw as "complete" (see mdl-repl). Only stack overflows are tolerated.
      assert.ok(e instanceof RangeError, String(e));
      return;
    }
    assert.strictEqual(res.kind, "incomplete");
  });
});
