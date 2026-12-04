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
      "\uFEFF; \"multiline\r\n    comment\"\r\n<DEFINE F (A\\!-B)\r\n\"line1\r\n   line2\"\r\n%%42\r\n!<1 2!>\r\n.A\\!-B>\r\n";
    const res = formatDocument(crlfInput);
    assert.ok(res.status === "formatted" || res.status === "unchanged");
    assert.strictEqual(res.hasReadTimeEvaluation, true);
    assert.ok(res.text.startsWith("\uFEFF"));
    assert.ok(res.text.includes(';"multiline\r\n    comment"') || res.text.includes('; "multiline\r\n    comment"'));
    assert.ok(res.text.includes('"line1\r\n   line2"'));
    assert.ok(res.text.includes("A\\!-B"));
    assert.ok(res.text.includes("%%42"));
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

  it("Codex M4 regressions: escaped-newline \\uFEFF, READCHR/BIND abstention, output cap, wide form, and mdl-racket profile", () => {
    // High #1: escaped newline followed by whitespace + U+FEFF must not merge atoms
    const bomAtom = "A\\\n  \uFEFFB\n";
    const rBom = formatDocument(bomAtom);
    assert.strictEqual(rBom.text, bomAtom);

    // High #2: READCHR in %<...> and BIND ((READ-TABLE ...)) must abstain
    const rReadChr = formatDocument("<SETG X %<READCHR .INCHAN>  \n>");
    assert.strictEqual(rReadChr.status, "abstained");
    assert.strictEqual(rReadChr.code, "MDL-FMT-READ-EVAL");

    const rBind = formatDocument("<BIND ((READ-TABLE .TABLE))\n<READ>>\n");
    assert.strictEqual(rBind.status, "abstained");
    assert.strictEqual(rBind.code, "MDL-FMT-READER-CUSTOMIZED");

    // High #3: deep expansion exceeding maxFileSize abstains early
    const deepExpand = "<\n".repeat(1000) + "A\n" + ">".repeat(1000);
    const rDeep = formatDocument(deepExpand, { maxFileSize: 64 * 1024 });
    assert.strictEqual(rDeep.status, "abstained");
    assert.strictEqual(rDeep.code, "MDL-FMT-TOO-LARGE");

    // High #3: wide 8000-child form finishes fast
    const wide = "<LIST\n" + "  1\n".repeat(4000) + ">\n";
    const t0 = performance.now();
    const rWide = formatDocument(wide);
    const elapsedMs = performance.now() - t0;
    assert.ok(rWide.status === "unchanged" || rWide.status === "formatted");
    assert.ok(elapsedMs < 500, `Wide form took too long: ${elapsedMs}ms`);

    // Medium #2: mdl-racket profile abstains on reader-rejected syntax like ..X
    const rRacket = formatDocument("  ..X\n", { profile: "mdl-racket" });
    assert.strictEqual(rRacket.status, "abstained");
    assert.strictEqual(rRacket.code, "MDL-FMT-RACKET-UNSUPPORTED");

    // Round 2 High #1: leading BOM whitespace preserved so Racket AST stays unchanged
    const rLeadingBom = formatDocument("\uFEFF  FOO\n");
    assert.strictEqual(rLeadingBom.status, "unchanged");
    assert.strictEqual(rLeadingBom.text, "\uFEFF  FOO\n");

    // Round 2 High #2: nested unknown form inside ReadMacro must abstain
    const rNestedReadEval = formatDocument("%<LIST <TAKE-CHAR>>  \n");
    assert.strictEqual(rNestedReadEval.status, "abstained");
    assert.strictEqual(rNestedReadEval.code, "MDL-FMT-READ-EVAL");

    // Round 2 High #3: deeply nested doc with many lines formats in O(N log N) well under 200ms
    const nested48k = "<\n".repeat(500) + "1\n".repeat(1000) + ">".repeat(500) + "\n";
    const tNest = performance.now();
    const rNest48 = formatDocument(nested48k);
    assert.ok(rNest48.status === "formatted" || rNest48.status === "unchanged");
    assert.ok(performance.now() - tNest < 200, "Deeply nested doc took too long");

    // Round 2 Med #1: UTF-8 multi-byte byte cap enforced strictly
    const mbInput = "<DEFINE F ()\n\"" + "é".repeat(503) + "\">\n"; // 1023 UTF-8 bytes -> 1025 > 1024
    const rByteCap = formatDocument(mbInput, { maxFileSize: 1024 });
    assert.strictEqual(rByteCap.status, "abstained");
    assert.strictEqual(rByteCap.code, "MDL-FMT-TOO-LARGE");

    // Round 3: OBLIST-qualified ReadMacro head, %#FORM, 4000 nested quotes, and hard cap clamping
    assert.strictEqual(formatDocument("%<LIST <LIST!-MY-OBLIST>>  \n").code, "MDL-FMT-READ-EVAL");
    assert.strictEqual(formatDocument("%#FORM <TAKE-CHAR>  \n").code, "MDL-FMT-READ-EVAL");
    assert.strictEqual(formatDocument("%#FORM (TAKE-CHAR)  \n").code, "MDL-FMT-READ-EVAL");
    assert.strictEqual(formatDocument("%,<TAKE-CHAR #WORD 1>  \n").code, "MDL-FMT-READ-EVAL");
    const nestedReadMacros = "%".repeat(16384) + "42\n";
    const tRm = performance.now();
    assert.strictEqual(formatDocument(nestedReadMacros).status, "unchanged");
    assert.ok(performance.now() - tRm < 300, "16k nested ReadMacros took too long");
    assert.strictEqual(formatDocument("%'".repeat(100) + "X\n").status, "abstained");
    const quotes4k = "'".repeat(4000) + "<A\n1>\n";
    const tq = performance.now();
    const rq = formatDocument(quotes4k);
    assert.ok(rq.status === "formatted" || rq.status === "unchanged");
    assert.ok(performance.now() - tq < 200, "4000 nested quotes took too long");
    assert.strictEqual(validateFormatterConfig({ maxFileSize: 99_999_999 }).valid, false);

    // Part A §4 safety hardening: rebound allowlisted names, indirect READ-TABLE, EVALTYPE/APPLYTYPE, OBLIST
    assert.strictEqual(formatDocument("<DEFINE + (A B) <READCHR>>\n%<+ 1 2>\n").code, "MDL-FMT-READ-EVAL");
    assert.strictEqual(formatDocument("<SET T ,READ-TABLE>\n<DEFINE F ()\n1>\n").code, "MDL-FMT-READER-CUSTOMIZED");
    assert.strictEqual(formatDocument("<EVALTYPE FIX>\n<DEFINE F ()\n1>\n").code, "MDL-FMT-EVAL-CUSTOMIZED");
    assert.strictEqual(formatDocument("<APPLYTYPE FOO>\n<DEFINE F ()\n1>\n").code, "MDL-FMT-EVAL-CUSTOMIZED");
    assert.strictEqual(formatDocument("%<MY-OB!-LIST>\n").code, "MDL-FMT-READ-EVAL");
    assert.strictEqual(formatDocument("<DEFINE F ()\n%<>>\n").status, "formatted");
  });

  it("resolveEffectiveFormatterConfig enforces shared CLI/LSP/project precedence", async () => {
    const { resolveEffectiveFormatterConfig } = await import("../src/index.js");
    const eff = resolveEffectiveFormatterConfig({
      lspOptions: { tabSize: 8, insertSpaces: true },
      projectConfig: {
        profile: "mdl-racket",
        format: { indentSize: 4, useTabs: true },
        limits: { maxFileSize: 50000 },
      },
      editorSettings: { indentSize: 3 },
      cliOverrides: { useTabs: false, maxFileSize: 99_999_999 },
    });
    assert.strictEqual(eff.valid, true);
    assert.strictEqual(eff.config.indentSize, 3); // editor > project (4) > lsp (8)
    assert.strictEqual(eff.config.useTabs, false); // cli > project (true) > lsp (false)
    assert.strictEqual(eff.config.profile, "mdl-racket"); // from project
    assert.strictEqual(eff.config.maxFileSize, 8_388_608); // clamped to HARD_MAX_FILE_SIZE
  });

  it("Codex Part A regressions: %'/%,/%, indirect LOOKUP READ-TABLE, and CLI maxFileSize precedence", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { runCli } = await import("../src/cli.js");
    const { resolveEffectiveFormatterConfig } = await import("../src/config.js");

    // 1. %', %,, %. can invoke rebound QUOTE/GVAL/LVAL at read time -> abstain
    for (const sample of ["%'\"X\"  \n", "%,X  \n", "%.X  \n"]) {
      const r = formatDocument(sample);
      assert.strictEqual(r.status, "abstained", `Expected abstention for ${JSON.stringify(sample)}`);
      assert.strictEqual(r.code, "MDL-FMT-READ-EVAL");
    }

    // 2. Indirect READ-TABLE/EVALTYPE lookup via String literal -> abstain
    const indirect = '<SET <LOOKUP "READ-TABLE" <ROOT>> .MY-TABLE>\n<LIST\n  X>\n';
    const rIndirect = formatDocument(indirect);
    assert.strictEqual(rIndirect.status, "abstained");
    assert.strictEqual(rIndirect.code, "MDL-FMT-READER-CUSTOMIZED");

    // 3. indentSize upper bound is 8 consistently
    const rBadIndent = resolveEffectiveFormatterConfig({ lspOptions: { tabSize: 12 } });
    assert.strictEqual(rBadIndent.config.indentSize, 2);

    // 4. CLI maxFileSize precedence: CLI override > mdl.project.json > default
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-fmt-prec-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "mdl.project.json"),
        JSON.stringify({ limits: { maxFileSize: 2048 } }),
        "utf8"
      );
      const medium = `<DEFINE BIG ()\n${"  1\n".repeat(700)}>\n`; // ~2815 bytes (> 2048)
      const file = path.join(tmp, "big.mdl");
      fs.writeFileSync(file, medium, "utf8");

      // Without --max-file-size, project limit (2048) skips the 2815-byte file cleanly
      let err = "";
      const projectPath = path.join(tmp, "mdl.project.json");
      const codeProjectLimit = await runCli(["--check", "--strict", "--project", projectPath, file], {
        stdout: () => {},
        stderr: (s: string) => {
          err += s;
        },
        readStdin: async () => Buffer.alloc(0),
      });
      assert.strictEqual(codeProjectLimit, 1, `Expected project limit skip exit 1, got ${codeProjectLimit}: ${err}`);
      assert.ok(err.includes("Skipping oversized file"), `Expected oversized skip message, got: ${err}`);

      // With --max-file-size 4096, CLI override wins over project limit 2048
      err = "";
      const codeCliOverride = await runCli(
        ["--check", "--strict", "--project", projectPath, "--max-file-size", "4096", file],
        {
          stdout: () => {},
          stderr: (s: string) => {
            err += s;
          },
          readStdin: async () => Buffer.alloc(0),
        }
      );
      assert.strictEqual(codeCliOverride, 0, `Expected CLI --max-file-size 4096 to override project 2048: ${err}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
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
