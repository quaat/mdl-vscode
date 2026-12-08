import * as assert from "node:assert";
import { ListenerState } from "@mdl-tools/runtime";
import { extractCurrentForm, isIncompleteMdlInput } from "../src/runtime/formExtractor";
import { ListenerTerminalController } from "../src/runtime/listenerTerminal";

describe("M6A CST Form Extractor", () => {
  it("extracts the enclosing top-level MDL form at cursor and right after closing delimiter", () => {
    const src = "<SETG A 1>\n<DEFINE FOO (X)\n  <+ .X 1>>\n";
    const insideOffset = src.indexOf(".X");
    const res1 = extractCurrentForm(src, insideOffset);
    assert.strictEqual(res1.ok, true);
    if (res1.ok) {
      assert.strictEqual(res1.source, "<DEFINE FOO (X)\n  <+ .X 1>>");
    }

    const afterCloseOffset = src.indexOf(">>") + 2;
    const res2 = extractCurrentForm(src, afterCloseOffset);
    assert.strictEqual(res2.ok, true);
    if (res2.ok) {
      assert.strictEqual(res2.source, "<DEFINE FOO (X)\n  <+ .X 1>>");
    }
  });

  it("refuses forms with syntax errors or unclosed delimiters", () => {
    const src = "<DEFINE BROKEN (X)\n  <+ .X 1>\n";
    const res = extractCurrentForm(src, src.indexOf(".X"));
    assert.strictEqual(res.ok, false);
    if (!res.ok) {
      assert.strictEqual(res.code, "SYNTAX_ERROR");
    }
  });

  it("refuses form extraction when READ-TABLE/PARSE-TABLE customization is detected", () => {
    const src = "<SETG READ-TABLE <VECTOR>>\n<+ 1 2>\n";
    const res = extractCurrentForm(src, src.indexOf("<+ 1 2>"));
    assert.strictEqual(res.ok, false);
    if (!res.ok) {
      assert.strictEqual(res.code, "READER_CUSTOMIZATION");
    }
  });

  it("detects incomplete multiline MDL input accurately", () => {
    assert.strictEqual(isIncompleteMdlInput("<DEFINE FOO (X)"), true);
    assert.strictEqual(isIncompleteMdlInput("<PRINC \"unterminated"), true);
    assert.strictEqual(isIncompleteMdlInput("<+ 1 2>"), false);
    assert.strictEqual(isIncompleteMdlInput("   "), false);
  });
});

describe("M6A ListenerTerminalController", () => {
  it("supports line editing, multiline continuation, Ctrl+C interrupt, and retains transcript", async () => {
    const writes: string[] = [];
    const evaluated: string[] = [];
    const inputs: Array<{ data: string; eof: boolean }> = [];
    let interrupts = 0;
    let closeCalls = 0;
    let state: ListenerState = "ready";

    const ctrl = new ListenerTerminalController({
      onWrite: (d) => writes.push(d),
      onClose: () => {
        closeCalls++;
      },
      onEvaluate: (s) => {
        evaluated.push(s);
      },
      onSendInput: (data, eof) => {
        inputs.push({ data, eof });
      },
      onInterrupt: () => {
        interrupts++;
      },
      getState: () => state,
    });

    ctrl.open();
    assert.ok(writes.join("").includes("MDL> "));

    // Type incomplete form, hit Enter -> continuation prompt ".. "
    ctrl.handleInput("<+ 1\r");
    assert.strictEqual(evaluated.length, 0);
    assert.ok(writes.join("").includes(".. "));

    // Backspace test + complete form
    ctrl.handleInput("9\x7f2>\r");
    assert.deepStrictEqual(evaluated, ["<+ 1\n2>"]);

    // While evaluating, Ctrl+C calls onInterrupt and Enter forwards stdin
    state = "evaluating";
    ctrl.handleInput("hello\r");
    assert.deepStrictEqual(inputs, [{ data: "hello\n", eof: false }]);
    ctrl.handleInput("\x03");
    assert.strictEqual(interrupts, 1);

    // Split CRLF output normalization without auto-closing terminal
    ctrl.writeOutput("line1\r");
    ctrl.writeOutput("\nline2\n");
    assert.ok(writes.join("").includes("line1\r\nline2\r\n"));
    assert.strictEqual(closeCalls, 0);
  });

  it("buffers pre-open writes and flushes them when open() is called", () => {
    const writes: string[] = [];
    const ctrl = new ListenerTerminalController({
      onWrite: (d) => writes.push(d),
      onClose: () => undefined,
      onEvaluate: () => undefined,
      onSendInput: () => undefined,
      onInterrupt: () => undefined,
      getState: () => "ready",
    });

    ctrl.writeLine("; early output");
    assert.strictEqual(writes.length, 0);
    ctrl.open();
    const text = writes.join("");
    assert.ok(text.includes("MDL Interactive Listener"));
    assert.ok(text.includes("; early output\r\n"));
  });
});
