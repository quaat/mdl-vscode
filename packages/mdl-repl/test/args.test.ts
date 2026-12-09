import * as assert from "node:assert";
import * as path from "node:path";
import { CliUsageError, parseCliArgs } from "../src/args";
import { codePointToUtf16Offset, extractFormForEditor, utf16ToCodePointOffset } from "../src/editor";
import { formatEvalResult } from "../src/format";

describe("@mdl-tools/repl argument parsing", () => {
  const cwd = path.resolve("/work/project");

  it("defaults to an interactive REPL rooted at the working directory", () => {
    const o = parseCliArgs([], {}, cwd);
    assert.deepStrictEqual(o.mode, { kind: "repl" });
    assert.strictEqual(o.rootDir, cwd);
    assert.strictEqual(o.racketPath, undefined);
    assert.strictEqual(o.mdlRacketPath, undefined);
    assert.strictEqual(o.prompt, true);
    assert.strictEqual(o.banner, true);
    assert.strictEqual(o.showTypes, false);
  });

  it("parses runtime selection flags, resolving relative paths", () => {
    const o = parseCliArgs(
      ["--root", "sub", "--racket=bin/racket", "--mdl-racket-path", "../mdl-racket", "--show-types", "--no-prompt", "--no-banner"],
      {},
      cwd
    );
    assert.strictEqual(o.rootDir, path.join(cwd, "sub"));
    assert.strictEqual(o.racketPath, path.join(cwd, "bin/racket"));
    assert.strictEqual(o.mdlRacketPath, path.resolve(cwd, "../mdl-racket"));
    assert.strictEqual(o.showTypes, true);
    assert.strictEqual(o.prompt, false);
    assert.strictEqual(o.banner, false);
    assert.strictEqual(parseCliArgs(["--racket", "racket"], {}, cwd).racketPath, "racket");
  });

  it("reads runtime defaults from the environment", () => {
    const o = parseCliArgs([], { MDL_REPL_RACKET: "/opt/racket/bin/racket", MDL_REPL_MDL_RACKET_PATH: "/src/mdl-racket" }, cwd);
    assert.strictEqual(o.racketPath, "/opt/racket/bin/racket");
    assert.strictEqual(o.mdlRacketPath, "/src/mdl-racket");
  });

  it("supports help, version, check, and editor helper modes", () => {
    assert.strictEqual(parseCliArgs(["--help"], {}, cwd).mode.kind, "help");
    assert.strictEqual(parseCliArgs(["-v"], {}, cwd).mode.kind, "version");
    assert.strictEqual(parseCliArgs(["--check"], {}, cwd).mode.kind, "check");
    assert.deepStrictEqual(parseCliArgs(["--form-at", "12"], {}, cwd).mode, { kind: "form", which: "current", offset: 12 });
    assert.deepStrictEqual(parseCliArgs(["--form-before=3"], {}, cwd).mode, { kind: "form", which: "preceding", offset: 3 });
  });

  it("rejects unknown options and missing or malformed values", () => {
    assert.throws(() => parseCliArgs(["--bogus"], {}, cwd), CliUsageError);
    assert.throws(() => parseCliArgs(["--root"], {}, cwd), CliUsageError);
    assert.throws(() => parseCliArgs(["--form-at", "-1"], {}, cwd), CliUsageError);
    assert.throws(() => parseCliArgs(["--form-at", "x"], {}, cwd), CliUsageError);
  });
});

describe("@mdl-tools/repl editor helpers", () => {
  it("converts between code point and UTF-16 offsets", () => {
    const text = "a😀b";
    assert.strictEqual(codePointToUtf16Offset(text, 2), 3);
    assert.strictEqual(utf16ToCodePointOffset(text, 3), 2);
    assert.strictEqual(codePointToUtf16Offset(text, 99), text.length);
  });

  it("extracts forms using code point offsets around non-BMP characters", () => {
    const text = ';"😀😀"\n<SETG X "😀">\n<+ 1 2>\n';
    const cur = extractFormForEditor(text, "current", 9);
    assert.deepStrictEqual(cur, { ok: true, start: 6, end: 18, source: '<SETG X "😀">' });
    const prev = extractFormForEditor(text, "preceding", [...text].length);
    assert.deepStrictEqual(prev, { ok: true, start: 19, end: 26, source: "<+ 1 2>" });
    const none = extractFormForEditor("   ", "current", 1);
    assert.strictEqual(none.ok, false);
  });
});

describe("@mdl-tools/repl result formatting", () => {
  it("prints PRIN1 values verbatim, with optional types and truncation notes", () => {
    const out = formatEvalResult(
      { status: "ok", results: [{ value: "42", type: "FIX" }, { value: '"a<b>"', type: "STRING", truncated: true }] },
      { showTypes: true }
    );
    assert.strictEqual(out, '42  ; FIX\n"a<b>"  ; STRING  ; [value truncated]\n');
  });

  it("prints partial results before diagnostics, with a location line", () => {
    const out = formatEvalResult(
      {
        status: "error",
        results: [{ value: "2", type: "FIX" }],
        error: { stage: "reader", code: "READER_ERROR", message: "unexpected closing delimiter", file: "<listener>", line: 1, column: 8 },
      },
      { showTypes: false }
    );
    assert.strictEqual(out, "2\n** READER_ERROR (reader): unexpected closing delimiter\n**   at <listener>:1:8\n");
  });

  it("explains unsupported #lang module loads", () => {
    const out = formatEvalResult(
      { status: "unsupported", results: [], error: { stage: "loader", code: "UNSUPPORTED_MODE", message: "no" } },
      { showTypes: false, loadedPath: "m.mdl" }
    );
    assert.match(out, /UNSUPPORTED_MODE/);
    assert.match(out, /racket FILE/);
  });
});
