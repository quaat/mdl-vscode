import * as assert from "assert";
import { lex } from "../src/lexer";

describe("MDL Lexer (traceability)", () => {
  it("ST-01/ST-02: lexes whitespace, form feeds, CR, TAB, and NUL losslessly", () => {
    const input = "A \t\r\n\f\v\0B";
    const res = lex(input);
    assert.strictEqual(res.tokens.map((t) => t.text).join(""), input);
    assert.strictEqual(res.tokens[1].kind, "whitespace");
  });

  it("ST-05/ST-06/ST-07: lexes FIX decimal, N., negative, and octal *N*", () => {
    const res = lex("42 -7 +3 10. *10* *777*");
    const nums = res.tokens.filter((t) => t.kind === "number");
    assert.deepStrictEqual(
      nums.map((t) => [t.text, t.subkind]),
      [
        ["42", "fix"],
        ["-7", "fix"],
        ["+3", "fix"],
        ["10.", "fixDecimal"],
        ["*10*", "octal"],
        ["*777*", "octal"],
      ]
    );
  });

  it("ST-08/ST-09: lexes FLOAT decimal-point, leading-dot, and scientific", () => {
    const res = lex("1.5 .5 .05 .5E1 10E-1 1.5e+2");
    const nums = res.tokens.filter((t) => t.kind === "number");
    assert.deepStrictEqual(
      nums.map((t) => [t.text, t.subkind]),
      [
        ["1.5", "float"],
        [".5", "float"],
        [".05", "float"],
        [".5E1", "float"],
        ["10E-1", "float"],
        ["1.5e+2", "float"],
      ]
    );
  });

  it("ST-08/ST-23: distinguishes .5 (float) from .5A, .5., .5.5, .FOO (lval)", () => {
    const res = lex(".5 .5A .5. .5.5 .FOO");
    const nonWs = res.tokens.filter((t) => t.kind !== "whitespace");
    assert.strictEqual(nonWs[0].kind, "number");
    assert.strictEqual(nonWs[1].kind, "prefix");
    assert.strictEqual(nonWs[2].kind, "atom");
    assert.strictEqual(nonWs[2].text, "5A");
    assert.strictEqual(nonWs[3].kind, "prefix");
    assert.strictEqual(nonWs[4].text, "5.");
    assert.strictEqual(nonWs[5].kind, "prefix");
    assert.strictEqual(nonWs[6].text, "5.5");
    assert.strictEqual(nonWs[7].kind, "prefix");
    assert.strictEqual(nonWs[8].text, "FOO");
  });

  it("ST-10: handles backslash escapes in atoms and skips numeric classification", () => {
    const res = lex("A\\!B A\\\\B \\!A \\5 .\\5");
    const atoms = res.tokens.filter((t) => t.kind === "atom");
    assert.strictEqual(atoms.length, 5);
    assert.strictEqual(atoms[0].pname, "A!B");
    assert.strictEqual(atoms[0].escaped, true);
    assert.strictEqual(atoms[1].pname, "A\\B");
    assert.strictEqual(atoms[2].pname, "!A");
    assert.strictEqual(atoms[3].pname, "5");
    assert.strictEqual(atoms[4].pname, "5");
  });

  it("ST-11: splits OBLIST trailers on processed pname recursively and supports ROOT !-", () => {
    const res = lex("A!-OB B!-A!-OB TOPLEVEL!- A\\!-B DEAD\\!!-WORDS");
    const atoms = res.tokens.filter((t) => t.kind === "atom");
    assert.deepStrictEqual(
      atoms.map((a) => [a.pname, a.trailers]),
      [
        ["A", ["OB"]],
        ["B", ["A", "OB"]],
        ["TOPLEVEL", [""]],
        ["A", ["B"]],
        ["DEAD!", ["WORDS"]],
      ]
    );
  });

  it("ST-12: lexes multi-line strings with escapes and detects unterminated strings", () => {
    const ok = lex('"hello\n\\"world\\"\\\\"');
    assert.strictEqual(ok.tokens.length, 1);
    assert.strictEqual(ok.tokens[0].kind, "string");
    if (ok.tokens[0].kind === "string") {
      assert.strictEqual(ok.tokens[0].unterminated, false);
    }

    const bad = lex('"unterminated');
    assert.strictEqual(bad.tokens[0].kind, "string");
    if (bad.tokens[0].kind === "string") {
      assert.strictEqual(bad.tokens[0].unterminated, true);
    }
    assert.strictEqual(bad.diagnostics[0].code, "MDL-SYN-001");
  });

  it("ST-13/ST-14: lexes !\\c and legacy !\"c characters, and detects EOF", () => {
    const res = lex('!\\a !\\( !"b');
    const chars = res.tokens.filter((t) => t.kind === "character");
    assert.deepStrictEqual(
      chars.map((c) => c.text),
      ["!\\a", "!\\(", '!"b']
    );
    const eof = lex("!\\");
    assert.strictEqual(eof.tokens[0].kind, "character");
    if (eof.tokens[0].kind === "character") {
      assert.strictEqual(eof.tokens[0].unterminated, true);
    }
    assert.strictEqual(eof.diagnostics[0].code, "MDL-SYN-008");
  });

  it("ST-17/ST-21: lexes ![ !] !< !> and stops atoms before !] and !>", () => {
    const res = lex("![1 2!] !<FOO .X!>");
    assert.deepStrictEqual(
      res.tokens.filter((t) => t.kind !== "whitespace").map((t) => [t.kind, t.text]),
      [
        ["open", "!["],
        ["number", "1"],
        ["number", "2"],
        ["close", "!]"],
        ["prefix", "!"],
        ["open", "<"],
        ["atom", "FOO"],
        ["prefix", "."],
        ["atom", "X"],
        ["close", "!>"],
      ]
    );
  });

  it("ST-29/ST-33: lexes % %% and #lang mdl first line (not across newlines)", () => {
    const res = lex("#lang mdl\n%<+ 1 2> %%<SET A 1>");
    assert.strictEqual(res.tokens[0].kind, "langLine");
    assert.strictEqual(res.tokens[0].text, "#lang mdl");
    const prefixes = res.tokens.filter((t) => t.kind === "prefix");
    assert.deepStrictEqual(
      prefixes.map((p) => p.text),
      ["%", "%%"]
    );

    const acrossNewline = lex("#lang\nmdl");
    assert.notStrictEqual(acrossNewline.tokens[0].kind, "langLine");

    const bareHash = lex("(#)");
    const hashAtom = bareHash.tokens.find((t) => t.text === "#");
    assert.strictEqual(hashAtom?.kind, "atom");
  });

  it("handles leading !- and records exact trailerStartOffset even with backslash escapes", () => {
    const res = lex("!-FOO !- FOO!-OB A\\!-B");
    const atoms = res.tokens.filter((t) => t.kind === "atom");
    assert.strictEqual(atoms.length, 4);
    if (
      atoms[0].kind === "atom" &&
      atoms[1].kind === "atom" &&
      atoms[2].kind === "atom" &&
      atoms[3].kind === "atom"
    ) {
      assert.strictEqual(atoms[0].pname, "");
      assert.deepStrictEqual(atoms[0].trailers, ["FOO"]);
      assert.strictEqual(atoms[0].trailerStartOffset, atoms[0].start);

      assert.strictEqual(atoms[1].pname, "");
      assert.deepStrictEqual(atoms[1].trailers, [""]);
      assert.strictEqual(atoms[1].trailerStartOffset, atoms[1].start);

      assert.strictEqual(atoms[2].pname, "FOO");
      assert.deepStrictEqual(atoms[2].trailers, ["OB"]);
      assert.strictEqual(atoms[2].trailerStartOffset, atoms[2].start + 3);

      assert.strictEqual(atoms[3].pname, "A");
      assert.deepStrictEqual(atoms[3].trailers, ["B"]);
      assert.strictEqual(atoms[3].trailerStartOffset, atoms[3].start + 1);
    }
  });
});
