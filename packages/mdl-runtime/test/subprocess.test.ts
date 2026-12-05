import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { MdlRuntimeRunner } from "../src/index";

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    if (process.platform === "linux") {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
        const rparen = stat.lastIndexOf(")");
        if (rparen !== -1) {
          const state = stat.slice(rparen + 2, rparen + 3);
          if (state === "Z" || state === "X") return false;
        }
      } catch {
        return false;
      }
    }
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

async function waitForPidDead(pid: number, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !isPidAlive(pid);
}

describe("@mdl-tools/runtime real subprocess lifecycle (M5)", () => {
  const nodeExe = process.execPath;

  it("1. successful execution", async () => {
    const runner = new MdlRuntimeRunner();
    const s = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: ["console.log('ok-sub');"],
      runtime: { racketPath: nodeExe },
    });
    s.endStdin();
    const out = await s.done;
    assert.strictEqual(out.status, "success");
    assert.strictEqual(out.exitCode, 0);
    assert.strictEqual(out.stdout.trim(), "ok-sub");
    assert.strictEqual(runner.getActiveSessionIds().length, 0);
  });

  it("2. launch failure (invalid non-executable / missing file)", async () => {
    const runner = new MdlRuntimeRunner();
    assert.throws(() =>
      runner.start({
        entryFile: "/tmp/a.mdl",
        workingDirectory: os.tmpdir(),
        mode: "lang-mdl",
        runtime: { racketPath: path.join(os.tmpdir(), "missing-bin-xyz-123") },
      })
    );
  });

  it("3. non-zero exit", async () => {
    const runner = new MdlRuntimeRunner();
    const s = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: ["process.stderr.write('boom\\n'); process.exit(7);"],
      runtime: { racketPath: nodeExe },
    });
    s.endStdin();
    const out = await s.done;
    assert.strictEqual(out.status, "runtime-failure");
    assert.strictEqual(out.exitCode, 7);
    assert.strictEqual(out.stderr.trim(), "boom");
  });

  it("4. interactive stdin", async () => {
    const runner = new MdlRuntimeRunner();
    const s = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: [
        "process.stdin.setEncoding('utf8'); process.stdin.on('data', d => { process.stdout.write('ECHO:' + d.trim()); process.exit(0); });",
      ],
      runtime: { racketPath: nodeExe },
      timeoutMs: 5000,
    });
    s.writeStdin("hello-mdl\n");
    const out = await s.done;
    assert.strictEqual(out.status, "success");
    assert.strictEqual(out.stdout, "ECHO:hello-mdl");
  });

  it("5. cancellation", async () => {
    const runner = new MdlRuntimeRunner();
    const s = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: ["setInterval(() => {}, 1000);"],
      runtime: { racketPath: nodeExe },
    });
    setTimeout(() => s.cancel(), 50);
    const out = await s.done;
    assert.strictEqual(out.status, "cancelled");
    assert.strictEqual(runner.getActiveSessionIds().length, 0);
  });

  it("6. timeout", async () => {
    const runner = new MdlRuntimeRunner();
    const s = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: ["setInterval(() => {}, 1000);"],
      runtime: { racketPath: nodeExe },
      timeoutMs: 120,
    });
    const out = await s.done;
    assert.strictEqual(out.status, "timeout");
    assert.strictEqual(runner.getActiveSessionIds().length, 0);
  });

  it("7. process-tree termination kills spawned grandchild process", async function () {
    this.timeout(10_000);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-tree-"));
    const pidFile = path.join(tmp, "grandchild.pid");
    try {
      const runner = new MdlRuntimeRunner();
      const script = [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        `const gc = spawn(${JSON.stringify(nodeExe)}, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });`,
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));`,
        "setInterval(() => {}, 1000);",
      ].join(" ");
      const s = runner.start({
        entryFile: "-e",
        workingDirectory: tmp,
        mode: "lang-mdl",
        args: [script],
        runtime: { racketPath: nodeExe },
      });

      const deadline = Date.now() + 5000;
      while (!fs.existsSync(pidFile) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(fs.existsSync(pidFile), "Grandchild PID file should have been written");
      const gcPid = Number(fs.readFileSync(pidFile, "utf8").trim());
      assert.ok(gcPid > 0 && isPidAlive(gcPid), "Grandchild should be alive before cancel");

      s.cancel();
      const out = await s.done;
      assert.strictEqual(out.status, "cancelled");
      const dead = await waitForPidDead(gcPid, 3000);
      assert.strictEqual(dead, true, `Grandchild PID ${gcPid} should be terminated`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("8. repeated cancellation is safe and idempotent", async () => {
    const runner = new MdlRuntimeRunner();
    const s = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: ["setInterval(() => {}, 1000);"],
      runtime: { racketPath: nodeExe },
    });
    setTimeout(() => {
      s.cancel();
      s.cancel();
      runner.cancel(s.sessionId);
    }, 50);
    const out = await s.done;
    assert.strictEqual(out.status, "cancelled");
    assert.strictEqual(runner.cancel(s.sessionId), false);
  });

  it("9. runtime disposal awaits session termination", async () => {
    const runner = new MdlRuntimeRunner();
    const s1 = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: ["setInterval(() => {}, 1000);"],
      runtime: { racketPath: nodeExe },
    });
    const s2 = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: ["setInterval(() => {}, 1000);"],
      runtime: { racketPath: nodeExe },
    });
    await new Promise((r) => setTimeout(r, 50));
    await runner.disposeAll(3000);
    const [o1, o2] = await Promise.all([s1.done, s2.done]);
    assert.strictEqual(o1.status, "cancelled");
    assert.strictEqual(o2.status, "cancelled");
    assert.strictEqual(runner.getActiveSessionIds().length, 0);
  });

  it("10. high-volume stdout and stderr", async () => {
    const runner = new MdlRuntimeRunner();
    const s = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: [
        "for (let i = 0; i < 200; i++) { process.stdout.write('OUT' + i + '\\n'); process.stderr.write('ERR' + i + '\\n'); }",
      ],
      runtime: { racketPath: nodeExe },
    });
    s.endStdin();
    const out = await s.done;
    assert.strictEqual(out.status, "success");
    assert.strictEqual(out.outputTruncated, false);
    assert.ok(out.stdout.includes("OUT199"));
    assert.ok(out.stderr.includes("ERR199"));
  });

  it("11. output truncation with multibyte UTF-8 characters avoids U+FFFD", async () => {
    const runner = new MdlRuntimeRunner();
    const streamed: string[] = [];
    const s = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: ["process.stdout.write('€'.repeat(50));"], // 3 bytes per char = 150 bytes
      runtime: { racketPath: nodeExe },
      maxOutputBytes: 20, // 20 bytes is not a multiple of 3 (should truncate to 18 bytes = 6 '€')
      onStdout: (c) => streamed.push(c),
    });
    s.endStdin();
    const out = await s.done;
    assert.strictEqual(out.status, "success");
    assert.strictEqual(out.outputTruncated, true);
    assert.strictEqual(out.stdout.includes("\uFFFD"), false, "Truncated stdout must not contain U+FFFD");
    assert.strictEqual(streamed.join("").includes("\uFFFD"), false);
    assert.ok(Buffer.byteLength(out.stdout, "utf8") <= 20);
  });

  it("12. cross-chunk multibyte UTF-8 split at maxOutputBytes avoids U+FFFD", async () => {
    const runner = new MdlRuntimeRunner();
    const streamed: string[] = [];
    // Write 3 ASCII bytes + first 2 bytes of '€' (0xE2 0x82), then pause and write 3rd byte (0xAC) + 'd'
    // With maxOutputBytes=5, chunk 1 has 3 complete bytes + 2 pending bytes; chunk 2 completes '€' exceeding 5 bytes.
    const script = [
      "process.stdout.write(Buffer.from([0x61, 0x62, 0x63, 0xe2, 0x82]));",
      "setTimeout(() => { process.stdout.write(Buffer.from([0xac, 0x64])); }, 40);",
    ].join(" ");
    const s = runner.start({
      entryFile: "-e",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
      args: [script],
      runtime: { racketPath: nodeExe },
      maxOutputBytes: 5,
      onStdout: (c) => streamed.push(c),
    });
    s.endStdin();
    const out = await s.done;
    assert.strictEqual(out.status, "success");
    assert.strictEqual(out.outputTruncated, true);
    assert.strictEqual(out.stdout, "abc");
    assert.strictEqual(out.stdout.includes("\uFFFD"), false);
    assert.strictEqual(streamed.join("").includes("\uFFFD"), false);
  });

  it("13. simultaneous cancellations and disposeAll surface termination errors cleanly", async () => {
    // 13a. Simultaneous cancellations on real processes
    const runner = new MdlRuntimeRunner();
    const sessions = [1, 2, 3].map(() =>
      runner.start({
        entryFile: "-e",
        workingDirectory: os.tmpdir(),
        mode: "lang-mdl",
        args: ["setInterval(() => {}, 1000);"],
        runtime: { racketPath: nodeExe },
      })
    );
    await new Promise((r) => setTimeout(r, 40));
    await Promise.all(sessions.map((s) => Promise.resolve(s.cancel())));
    const disposeOk = await runner.disposeAll(3000);
    assert.deepStrictEqual(disposeOk.remainingSessionIds, []);
    assert.deepStrictEqual(disposeOk.terminationErrors, []);
    const outcomes = await Promise.all(sessions.map((s) => s.done));
    assert.ok(outcomes.every((o) => o.status === "cancelled"));

    // 13b. Failed termination is surfaced in disposeAll.terminationErrors
    const fakeAdapter = {
      spawn: () => ({
        pid: 999999,
        onStdout: () => {},
        onStderr: () => {},
        onExit: () => {},
        onError: () => {},
        writeStdin: () => {},
        endStdin: () => {},
        kill: () => false,
      }),
      killProcessTree: () => Promise.reject(new Error("EPERM: simulated termination failure")),
    };
    const failRunner = new MdlRuntimeRunner(fakeAdapter, (p) => p ?? "/usr/bin/racket");
    failRunner.start({
      entryFile: "/ws/test.mdl",
      workingDirectory: os.tmpdir(),
      mode: "lang-mdl",
    });
    const disposeFail = await failRunner.disposeAll(50);
    assert.strictEqual(disposeFail.remainingSessionIds.length, 1);
    assert.ok(
      disposeFail.terminationErrors.some((e) => e.includes("simulated termination failure"))
    );
  });
});
