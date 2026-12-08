import * as assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MdlListenerSession,
  MdlRuntimeRunner,
  discoverTestsStatic,
  probeRuntime,
  runMdlTests,
} from "../packages/mdl-runtime/out/src/index.js";
import { DapSession } from "../packages/mdl-debug-adapter/out/src/dap.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const mdlRacketDir =
  process.env.MDL_RACKET_DIR?.trim() || path.join(ROOT, ".cache", "corpora", "mdl_racket");
const strict = process.env.MDL_CI_STRICT === "1";
const requireListener = process.env.MDL_REQUIRE_LISTENER === "1";
const requireDebugger = process.env.MDL_REQUIRE_DEBUGGER === "1";

async function main() {
  if (!fs.existsSync(mdlRacketDir)) {
    const msg = "[verify-examples] Pinned mdl_racket corpus not found; skipping";
    if (strict || requireListener || requireDebugger) throw new Error(msg);
    console.log(msg);
    return;
  }

  const probe = await probeRuntime({ mdlRacketPath: mdlRacketDir });
  if (!probe.ok) {
    if (!strict && !requireListener && !requireDebugger && probe.errorCode === "RACKET_NOT_FOUND") {
      console.log(`[verify-examples] ${probe.message} (skipping non-strict)`);
      return;
    }
    throw new Error(`[verify-examples] Runtime probe failed: ${probe.message}`);
  }
  console.log(`[verify-examples] ${probe.message}`);

  const runner = new MdlRuntimeRunner();
  const runtime = { mdlRacketPath: mdlRacketDir };

  // 1. Hello World
  const s1 = runner.start({
    entryFile: path.join(ROOT, "examples/01-hello-world/src/main.mdl"),
    workingDirectory: path.join(ROOT, "examples/01-hello-world"),
    mode: "lang-mdl",
    timeoutMs: 30_000,
    runtime,
  });
  s1.endStdin();
  const r1 = await s1.done;
  assert.strictEqual(r1.status, "success", r1.stderr);
  assert.strictEqual(r1.stdout.trim(), "Hello, MDL-Racket!");

  // 2. Recursive factorial
  const s2 = runner.start({
    entryFile: path.join(ROOT, "examples/02-factorial/src/main.mdl"),
    workingDirectory: path.join(ROOT, "examples/02-factorial"),
    mode: "lang-mdl",
    timeoutMs: 30_000,
    runtime,
  });
  s2.endStdin();
  const r2 = await s2.done;
  assert.strictEqual(r2.status, "success", r2.stderr);
  assert.strictEqual(r2.stdout.trim(), "5! = 120");

  // 3. Multi-file FLOAD
  const s3 = runner.start({
    entryFile: path.join(ROOT, "examples/03-multifile-fload/src/main.mud"),
    workingDirectory: path.join(ROOT, "examples/03-multifile-fload"),
    mode: "fload-loader",
    timeoutMs: 30_000,
    runtime,
  });
  s3.endStdin();
  const r3 = await s3.done;
  assert.strictEqual(r3.status, "success", r3.stderr);
  assert.strictEqual(r3.stdout.trim(), "7^2 = 49");

  // 4a. Deliberate reader error
  const s4a = runner.start({
    entryFile: path.join(ROOT, "examples/04-failing-diagnostics/src/reader_error.mdl"),
    workingDirectory: path.join(ROOT, "examples/04-failing-diagnostics"),
    mode: "lang-mdl",
    timeoutMs: 30_000,
    runtime,
  });
  s4a.endStdin();
  const r4a = await s4a.done;
  assert.strictEqual(r4a.status, "runtime-failure");
  assert.ok(r4a.diagnostics.length >= 1 && r4a.diagnostics[0].hasPosition === true);

  // 4b. Deliberate runtime error
  const s4b = runner.start({
    entryFile: path.join(ROOT, "examples/04-failing-diagnostics/src/runtime_error.mdl"),
    workingDirectory: path.join(ROOT, "examples/04-failing-diagnostics"),
    mode: "lang-mdl",
    timeoutMs: 30_000,
    runtime,
  });
  s4b.endStdin();
  const r4b = await s4b.done;
  assert.strictEqual(r4b.status, "runtime-failure");
  assert.ok(r4b.diagnostics.length >= 1 && r4b.diagnostics[0].hasPosition === false);

  // 5. Test suite discovery + execution (passing + failing)
  const testFile = path.join(ROOT, "examples/05-test-suite/tests/math.test.mdl");
  const discovered = discoverTestsStatic(fs.readFileSync(testFile, "utf8"), testFile);
  assert.strictEqual(discovered.length, 2);
  const suite = await runMdlTests(
    {
      filePath: testFile,
      workingDirectory: path.join(ROOT, "examples/05-test-suite"),
      mode: "lang-mdl",
      discoveredNames: discovered.map((d) => d.name),
      runtime,
    },
    runner
  );
  assert.strictEqual(suite.status, "passed", `Expected passed suite, got ${suite.status}`);
  assert.strictEqual(suite.outcome.status, "success", suite.outcome.stderr);
  assert.deepStrictEqual(
    suite.cases.map((c) => [c.name, c.status]),
    [
      ["TEST-ADD", "passed"],
      ["TEST-MUL", "passed"],
    ]
  );

  // 5b. Failing test suite assertion
  const os = await import("node:os");
  const failTmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-fail-suite-"));
  try {
    const failTestFile = path.join(failTmp, "fail.test.mdl");
    fs.writeFileSync(
      failTestFile,
      [
        "#lang mdl",
        '<DEFINE TEST-FAIL () <PRINC "MDL-TEST-FAIL TEST-FAIL: expected 4 got 5"> <CRLF> <ERROR TEST-FAILURE "failed">>',
        "<TEST-FAIL>",
        "",
      ].join("\n"),
      "utf8"
    );
    const failDiscovered = discoverTestsStatic(fs.readFileSync(failTestFile, "utf8"), failTestFile);
    const failSuite = await runMdlTests(
      {
        filePath: failTestFile,
        workingDirectory: failTmp,
        mode: "lang-mdl",
        discoveredNames: failDiscovered.map((d) => d.name),
        runtime,
      },
      runner
    );
    assert.strictEqual(failSuite.status, "failed");
    assert.strictEqual(failSuite.cases.find((c) => c.name === "TEST-FAIL")?.status, "failed");
  } finally {
    fs.rmSync(failTmp, { recursive: true, force: true });
  }

  // 6. Real-world corpus workload check: mdl_websrv/src/hello_check.mdl
  const websrvHello = path.join(ROOT, ".cache", "corpora", "mdl_websrv", "src", "hello_check.mdl");
  let websrvChecked = false;
  if (fs.existsSync(websrvHello)) {
    const sWeb = runner.start({
      entryFile: websrvHello,
      workingDirectory: path.dirname(websrvHello),
      mode: "lang-mdl",
      timeoutMs: 30_000,
      runtime,
    });
    sWeb.endStdin();
    const rWeb = await sWeb.done;
    assert.strictEqual(rWeb.status, "success", rWeb.stderr);
    assert.strictEqual(rWeb.stdout.trim(), "hello from MDL");
    websrvChecked = true;
    console.log("[verify-examples] mdl_websrv/src/hello_check.mdl PASS");
  } else if (strict) {
    throw new Error(`[verify-examples] Missing mdl_websrv fixture: ${websrvHello}`);
  }

  // 7. Interactive listener example (mandatory when MDL_REQUIRE_LISTENER=1)
  if (requireListener && !probe.capabilities?.listenerSupported) {
    throw new Error("[verify-examples] MDL_REQUIRE_LISTENER=1 is set but listenerSupported !== true");
  }
  let listenerChecked = false;
  if (probe.capabilities?.listenerSupported) {
    const ex6Root = path.join(ROOT, "examples/06-interactive-listener");
    const session = new MdlListenerSession({
      rootDir: ex6Root,
      config: runtime,
      startTimeoutMs: 30_000,
    });
    try {
      await session.start();
      const loadRes = await session.load("defs.mud");
      assert.strictEqual(loadRes.status, "ok");
      const rSq = await session.evaluate("<SQUARE 7>");
      assert.strictEqual(rSq.status, "ok");
      assert.strictEqual(rSq.results[0]?.value, "49");
      const rSum = await session.evaluate("<SUM-TO 10>");
      assert.strictEqual(rSum.status, "ok");
      assert.strictEqual(rSum.results[0]?.value, "55");
      listenerChecked = true;
      console.log("[verify-examples] examples/06-interactive-listener PASS");
    } finally {
      await session.shutdown().catch(() => session.dispose());
    }
  }

  // 8. Native debugger example (mandatory when MDL_REQUIRE_DEBUGGER=1)
  let debuggerChecked = false;
  if (requireDebugger) {
    const debugProtoPath = path.join(mdlRacketDir, "mdl", "debug-protocol.rkt");
    if (!fs.existsSync(debugProtoPath)) {
      throw new Error(`[verify-examples] MDL_REQUIRE_DEBUGGER=1 but missing ${debugProtoPath}`);
    }
    const ex7Root = path.join(ROOT, "examples/07-debugger");
    const runDapCase = async (entryFile, bpFile, bpLine) => {
      const msgs = [];
      const waiters = [];
      let seq = 1;
      const session = new DapSession((m) => {
        msgs.push(m);
        for (const w of waiters.splice(0, waiters.length)) w();
      });
      const req = async (command, args) => {
        const s = seq++;
        await session.handleRequest({ seq: s, type: "request", command, arguments: args });
        const r = msgs.find((m) => m.type === "response" && m.request_seq === s);
        if (!r || !r.success) throw new Error(`DAP ${command} failed: ${JSON.stringify(r)}`);
        return r;
      };
      const waitEv = async (eventName, afterIdx = 0) => {
        const deadline = Date.now() + 20_000;
        while (true) {
          for (let i = afterIdx; i < msgs.length; i++) {
            if (msgs[i].type === "event" && msgs[i].event === eventName) {
              return { ev: msgs[i], idx: i };
            }
          }
          if (Date.now() > deadline) throw new Error(`Timed out waiting for DAP event ${eventName}`);
          await new Promise((res) => {
            const t = setTimeout(res, 50);
            waiters.push(() => {
              clearTimeout(t);
              res();
            });
          });
        }
      };
      try {
        await req("initialize", { adapterID: "mdl" });
        await req("launch", {
          program: entryFile,
          rootDir: ex7Root,
          mdlRacketPath: mdlRacketDir,
          stopOnEntry: false,
        });
        await waitEv("initialized");
        await req("setBreakpoints", { source: { path: bpFile }, breakpoints: [{ line: bpLine }] });
        await req("configurationDone", {});
        const s1 = await waitEv("stopped");
        assert.strictEqual(s1.ev.body?.reason, "breakpoint");
        await req("setBreakpoints", { source: { path: bpFile }, breakpoints: [] });
        await req("continue", { threadId: 1 });
        const ex = await waitEv("exited");
        assert.strictEqual(ex.ev.body?.exitCode, 0);
      } finally {
        await req("disconnect", { terminateDebuggee: true }).catch(() => undefined);
      }
    };

    await runDapCase(path.join(ex7Root, "rec.mdl"), path.join(ex7Root, "rec.mdl"), 4);
    await runDapCase(path.join(ex7Root, "main.mud"), path.join(ex7Root, "lib.mud"), 2);
    debuggerChecked = true;
    console.log("[verify-examples] examples/07-debugger PASS");
  }

  console.log(
    `[verify-examples] PASS: all examples verified${websrvChecked ? " + mdl_websrv check" : ""}${listenerChecked ? " + interactive listener" : ""}${debuggerChecked ? " + native debugger" : ""}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
