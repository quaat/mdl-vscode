import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  encodeFrame,
  FrameParseError,
  FrameParser,
  MAX_FRAME_BYTES,
  MAX_REQUEST_BYTES,
  MdlListenerCompatibilityError,
  MdlListenerManager,
  MdlListenerSession,
  probeRuntime,
  RequestTooLargeError,
} from "../src/index";

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-runtime-listener-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

describe("@mdl-tools/runtime listener protocol framing", () => {
  it("encodes and parses fragmented, multi-frame, and multi-byte UTF-8 payloads", () => {
    const f1 = encodeFrame({ id: "1", op: "evaluate", source: "λ café 🎉" });
    const f2 = encodeFrame({ id: "2", op: "shutdown" });
    const combined = Buffer.concat([f1, f2]);

    const frames: Record<string, unknown>[] = [];
    const errors: FrameParseError[] = [];
    const parser = new FrameParser(
      (frame) => frames.push(frame),
      (err) => errors.push(err)
    );

    // Feed byte-by-byte to exercise partial headers and split UTF-8 sequences
    for (let i = 0; i < combined.length; i++) {
      parser.feed(combined.subarray(i, i + 1));
    }

    assert.strictEqual(errors.length, 0);
    assert.strictEqual(frames.length, 2);
    assert.strictEqual(frames[0].source, "λ café 🎉");
    assert.strictEqual(frames[1].op, "shutdown");
  });

  it("rejects oversized requests in encodeFrame", () => {
    const big = "a".repeat(MAX_REQUEST_BYTES + 1);
    assert.throws(() => encodeFrame({ source: big }), RequestTooLargeError);
  });

  it("reports FRAME_TOO_LARGE and INVALID_FRAME errors without throwing", () => {
    const errors: FrameParseError[] = [];
    const parser = new FrameParser(
      () => undefined,
      (err) => errors.push(err)
    );

    parser.feed(Buffer.from(`Content-Length: ${MAX_FRAME_BYTES + 1}\r\n\r\n`, "utf8"));
    parser.feed(Buffer.from("Bad-Header: nope\r\n\r\n", "utf8"));
    parser.feed(Buffer.from("Content-Length: 4\r\n\r\n{bad", "utf8"));

    assert.strictEqual(errors.length, 3);
    assert.strictEqual(errors[0].code, "FRAME_TOO_LARGE");
    assert.strictEqual(errors[1].code, "INVALID_FRAME");
    assert.strictEqual(errors[2].code, "INVALID_FRAME");
  });
});

describe("@mdl-tools/runtime live listener session & manager", function () {
  this.timeout(30_000);

  const mdlRacketDir = process.env.MDL_RACKET_DIR?.trim();
  const requireListener = process.env.MDL_REQUIRE_LISTENER === "1";

  it("reports MdlListenerCompatibilityError when mdl/listener-protocol is missing", async function () {
    const probe = await probeRuntime();
    if (!probe.ok && probe.errorCode === "RACKET_NOT_FOUND") {
      if (requireListener) {
        assert.fail("MDL_REQUIRE_LISTENER=1 is set but Racket was not found");
      }
      this.skip();
      return;
    }

    await withTempDir(async (emptyRoot) => {
      const session = new MdlListenerSession({
        rootDir: emptyRoot,
        config: { mdlRacketPath: emptyRoot },
        startTimeoutMs: 10_000,
      });
      await assert.rejects(
        () => session.start(),
        (err: unknown) => err instanceof MdlListenerCompatibilityError
      );
      session.dispose();
    });
  });

  it("probeRuntime detects listenerSupported and capabilities when MDL_RACKET_DIR is set", async function () {
    if (!mdlRacketDir) {
      if (requireListener) {
        assert.fail("MDL_REQUIRE_LISTENER=1 is set but MDL_RACKET_DIR is missing");
      }
      this.skip();
      return;
    }
    const probe = await probeRuntime({ mdlRacketPath: mdlRacketDir });
    assert.strictEqual(probe.ok, true);
    assert.strictEqual(probe.capabilities?.listenerSupported, true);
    assert.ok(probe.capabilities?.listenerCapabilities?.protocolVersions.includes("1.0"));
    assert.strictEqual(probe.capabilities?.listenerCapabilities?.persistentSession, true);
    assert.strictEqual(probe.capabilities?.listenerCapabilities?.requestCorrelatedInput, true);
  });

  it("maintains persistent state, streams output, recovers from errors, interrupts loops, and loads files", async function () {
    if (!mdlRacketDir) {
      if (requireListener) {
        assert.fail("MDL_REQUIRE_LISTENER=1 is set but MDL_RACKET_DIR is missing");
      }
      this.skip();
      return;
    }

    await withTempDir(async (rootDir) => {
      fs.writeFileSync(path.join(rootDir, "defs.mud"), "<SETG LOADED-NUM 70>\n", "utf8");
      fs.writeFileSync(path.join(rootDir, "mod.mdl"), "#lang mdl\n<+ 1 2>\n", "utf8");

      const session = new MdlListenerSession({
        rootDir,
        config: { mdlRacketPath: mdlRacketDir },
      });

      const streamed: string[] = [];
      session.onOutput((ev) => {
        if (ev.stream === "stdout") streamed.push(ev.text);
      });

      const caps = await session.start();
      assert.strictEqual(caps.persistentSession, true);
      assert.strictEqual(session.getState(), "ready");

      // Persistent state + output streaming
      const r1 = await session.evaluate('<SETG X 41> <PRINC "hello-stream">');
      assert.strictEqual(r1.status, "ok");
      assert.ok(streamed.join("").includes("hello-stream"));

      const r2 = await session.evaluate("<+ ,X 1>");
      assert.strictEqual(r2.status, "ok");
      assert.strictEqual(r2.results[0]?.value, "42");

      // Error recovery preserves session state
      const badParse = await session.evaluate("<+ 1", "bad.mud");
      assert.strictEqual(badParse.status, "error");
      assert.strictEqual(badParse.error?.stage, "reader");

      const badRuntime = await session.evaluate("<UNBOUND-TEST-FN 1>", "rt.mud");
      assert.strictEqual(badRuntime.status, "error");
      assert.strictEqual(badRuntime.error?.stage, "runtime");

      const afterErr = await session.evaluate(",X");
      assert.strictEqual(afterErr.status, "ok");
      assert.strictEqual(afterErr.results[0]?.value, "41");

      // Interrupt tight loop and keep session healthy
      const loopPromise = session.evaluate("<REPEAT () <+ 1 1>>");
      await new Promise((r) => setTimeout(r, 150));
      const intRes = await session.interrupt();
      assert.strictEqual(intRes.interrupted, true);
      const loopOutcome = await loopPromise;
      assert.strictEqual(loopOutcome.status, "interrupted");

      const afterInterrupt = await session.evaluate("<+ 2 3>");
      assert.strictEqual(afterInterrupt.status, "ok");
      assert.strictEqual(afterInterrupt.results[0]?.value, "5");

      // Load historical .mud and reject #lang mdl
      const loadOk = await session.load("defs.mud");
      assert.strictEqual(loadOk.status, "ok");
      const loadedVal = await session.evaluate(",LOADED-NUM");
      assert.strictEqual(loadedVal.results[0]?.value, "70");

      const loadUnsupported = await session.load("mod.mdl");
      assert.strictEqual(loadUnsupported.status, "unsupported");
      assert.strictEqual(loadUnsupported.error?.code, "UNSUPPORTED_MODE");

      // Incremental % read-time eval & sourceDescriptor coordinate mapping
      const incRes = await session.evaluate("<SETG K 10> %<+ ,K 5>");
      assert.strictEqual(incRes.status, "ok");
      assert.deepStrictEqual(
        incRes.results.map((r) => r.value),
        ["10", "15"]
      );

      const descErr = await session.evaluate("<+ 1", {
        sourceName: "sel.mud",
        startLine: 10,
        startColumn: 5,
      });
      assert.strictEqual(descErr.status, "error");
      assert.strictEqual(descErr.error?.line, 10);

      // Request-correlated input with READSTRING and non-leaking EOF
      let sawWaiting = false;
      const offWait = session.onWaitingForInput((ev) => {
        sawWaiting = true;
        void session.sendInput("hi", true, ev.requestId);
      });
      const read1 = await session.evaluate("<READSTRING <ISTRING 2> ,INCHAN>");
      offWait();
      assert.strictEqual(sawWaiting, true);
      assert.strictEqual(read1.status, "ok");

      const offWait2 = session.onWaitingForInput((ev) => {
        void session.sendInput("ok", false, ev.requestId);
      });
      const read2 = await session.evaluate("<READSTRING <ISTRING 2> ,INCHAN>");
      offWait2();
      assert.strictEqual(read2.status, "ok");

      await session.shutdown();
      assert.strictEqual(session.getState(), "stopped");
    });
  });

  it("MdlListenerManager isolates sessions across workspace roots and supports reset/stop/disposeAll", async function () {
    if (!mdlRacketDir) {
      if (requireListener) {
        assert.fail("MDL_REQUIRE_LISTENER=1 is set but MDL_RACKET_DIR is missing");
      }
      this.skip();
      return;
    }

    await withTempDir(async (parent) => {
      const rootA = path.join(parent, "ws-a");
      const rootB = path.join(parent, "ws-b");
      fs.mkdirSync(rootA);
      fs.mkdirSync(rootB);

      const manager = new MdlListenerManager(4);
      const sA = await manager.getOrStart(rootA, { mdlRacketPath: mdlRacketDir });
      const sB = await manager.getOrStart(rootB, { mdlRacketPath: mdlRacketDir });

      await sA.evaluate("<SETG ISOLATED 111>");
      await sB.evaluate("<SETG ISOLATED 222>");

      const resA = await sA.evaluate(",ISOLATED");
      const resB = await sB.evaluate(",ISOLATED");
      assert.strictEqual(resA.results[0]?.value, "111");
      assert.strictEqual(resB.results[0]?.value, "222");

      const sA2 = await manager.reset(rootA, { mdlRacketPath: mdlRacketDir });
      const afterReset = await sA2.evaluate(",ISOLATED");
      assert.strictEqual(afterReset.status, "error");

      await manager.disposeAll();
      assert.deepStrictEqual(manager.listRoots(), []);
    });
  });
});
