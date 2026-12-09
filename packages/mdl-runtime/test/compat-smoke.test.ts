import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  MdlListenerSession,
  MdlRuntimeRunner,
  probeRuntime,
} from "../src/index";

describe("@mdl-tools/runtime debugger-runtime compatibility smoke", function () {
  this.timeout(25_000);

  const mdlRacketDir = process.env.MDL_RACKET_DIR?.trim();
  const requireDebugger = process.env.MDL_REQUIRE_DEBUGGER === "1";

  const sessions: MdlListenerSession[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (sessions.length > 0) {
      const s = sessions.pop()!;
      try {
        await s.shutdown();
      } catch {
        s.dispose();
      }
      s.dispose();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("verifies probeRuntime, #lang mdl execution, and persistent listener interrupt on debugger runtime", async function () {
    if (!mdlRacketDir) {
      if (requireDebugger) {
        assert.fail("MDL_REQUIRE_DEBUGGER=1 is set but MDL_RACKET_DIR is missing");
      }
      this.skip();
      return;
    }

    const probe = await probeRuntime({ mdlRacketPath: mdlRacketDir });
    assert.strictEqual(probe.ok, true);
    assert.strictEqual(probe.capabilities?.listenerSupported, true);
    assert.strictEqual(probe.capabilities?.debugSupported, true);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-compat-smoke-"));
    tempDirs.push(tmp);
    const file = path.join(tmp, "hello.mdl");
    fs.writeFileSync(file, '#lang mdl\n<PRIN1 <+ 20 22>>\n<CRLF>\n', "utf8");

    const runner = new MdlRuntimeRunner();
    const { done } = runner.start({
      entryFile: file,
      workingDirectory: tmp,
      mode: "lang-mdl",
      runtime: { mdlRacketPath: mdlRacketDir },
      timeoutMs: 10_000,
    });
    const execRes = await done;
    assert.strictEqual(execRes.status, "success");
    assert.ok(execRes.stdout.includes("42"));

    const session = new MdlListenerSession({
      rootDir: tmp,
      config: { mdlRacketPath: mdlRacketDir },
      controlTimeoutMs: 5_000,
    });
    sessions.push(session);
    await session.start();

    const warmup = await session.evaluate("<+ 1 1>");
    assert.strictEqual(warmup.status, "ok");
    assert.strictEqual(warmup.results[0]?.value, "2");

    const evalReady = new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        off();
        reject(new Error("Timed out waiting for evaluating state"));
      }, 5_000);
      const off = session.onStateChange((st) => {
        if (st === "evaluating") {
          clearTimeout(t);
          off();
          resolve();
        }
      });
    });
    const loop = session.evaluate("<REPEAT () <+ 1 1>>");
    await evalReady;
    const intRes = await session.interrupt();
    assert.strictEqual(intRes.interrupted, true);
    assert.strictEqual((await loop).status, "interrupted");

    const post = await session.evaluate("<+ 2 3>");
    assert.strictEqual(post.status, "ok", `Expected post-interrupt eval ok, got: ${JSON.stringify(post)}`);
    assert.strictEqual(post.results[0]?.value, "5");

    await session.shutdown();
  });
});
