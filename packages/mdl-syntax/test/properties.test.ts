import * as assert from "assert";
import * as fc from "fast-check";
import { lex, parse } from "../src/index";

describe("MDL Syntax Properties and Adversarial Inputs", () => {
  it("lossless property holds on 10,000 random inputs", () => {
    const charset = fc.constantFrom(
      "<", ">", "(", ")", "[", "]", "{", "}", '"', ";", ",", "'", ".", "!", "%", "#", "\\",
      "A", "B", "1", "0", " ", "\t", "\n", "\r", "\f", "\0", "-", "+", "*", "E", "\u001b"
    );
    const arb = fc.array(charset, { minLength: 0, maxLength: 60 }).map((a) => a.join(""));
    fc.assert(
      fc.property(arb, (input) => {
        const res = lex(input);
        assert.strictEqual(res.tokens.map((t) => t.text).join(""), input);
        const doc = parse(input);
        assert.strictEqual(doc.tokens.length, res.tokens.length);
      }),
      { numRuns: 10000 }
    );
  });

  it("handles 1,000,000 nested < without stack overflow in < 2s", () => {
    const input = "<".repeat(1_000_000);
    const t0 = Date.now();
    const doc = parse(input);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 2000, `Expected <2000ms, got ${elapsed}ms`);
    assert.strictEqual(doc.tokens.length, 1_000_000);
  });

  it("enforces maxFileSize and handles 5MB string, trailing escapes, and 100k unterminated strings", () => {
    const big = '"' + "a".repeat(5_000_000) + '"';
    const bigRes = lex(big);
    assert.strictEqual(bigRes.tooLarge, true);

    const trailingEsc = lex("ABC\\");
    assert.strictEqual(trailingEsc.diagnostics[0].code, "MDL-SYN-008");

    const trailingChar = lex("!\\");
    assert.strictEqual(trailingChar.diagnostics[0].code, "MDL-SYN-008");

    const manyStrings = '"a\n'.repeat(100_001);
    const t0 = Date.now();
    const res = parse(manyStrings);
    assert.ok(Date.now() - t0 < 2000);
    assert.ok(res.diagnostics.length > 0);

    // Random bytes (including control characters and non-ASCII)
    const bytes = Buffer.alloc(65_536);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = (i * 131 + 17) & 0xff;
    }
    const t1 = Date.now();
    const byteRes = parse(bytes.toString("latin1"));
    assert.ok(Date.now() - t1 < 2000);
    assert.strictEqual(byteRes.tokens.map((t) => t.text).join(""), bytes.toString("latin1"));
  });
});
