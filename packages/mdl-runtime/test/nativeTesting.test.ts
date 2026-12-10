import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildNativeTestPlan,
  discoverNativeTestsRuntime,
  discoverTestsStaticDetailed,
  encodeTestProtocolFrame,
  executeNativeTestPlan,
  probeRuntime,
  runTestProtocolRequest,
} from "../src/index";
import { ProcessAdapter, SpawnedProcessHandle } from "../src/types";

interface MockScript {
  onRun: (
    emitStdout: (buf: Buffer) => void,
    emitStderr: (buf: Buffer) => void,
    exit: (code: number | null, sig?: NodeJS.Signals | null) => void,
    killSpy: { killed: boolean; treeKilled: boolean }
  ) => void;
}

function makeMockAdapter(script: MockScript): {
  adapter: ProcessAdapter;
  killSpy: { killed: boolean; treeKilled: boolean };
} {
  const killSpy = { killed: false, treeKilled: false };
  const adapter: ProcessAdapter = {
    spawn(): SpawnedProcessHandle {
      let stdoutCb: ((c: Buffer) => void) | undefined;
      let stderrCb: ((c: Buffer) => void) | undefined;
      let exitCb: ((code: number | null, sig: NodeJS.Signals | null) => void) | undefined;
      return {
        pid: 424242,
        onStdout(cb) {
          stdoutCb = cb;
        },
        onStderr(cb) {
          stderrCb = cb;
        },
        onExit(cb) {
          exitCb = cb;
        },
        onError() {},
        writeStdin() {},
        endStdin() {
          queueMicrotask(() => {
            script.onRun(
              (b) => stdoutCb?.(b),
              (b) => stderrCb?.(b),
              (code, sig = null) => exitCb?.(code, sig),
              killSpy
            );
          });
        },
        kill() {
          killSpy.killed = true;
          return true;
        },
      };
    },
    async killProcessTree() {
      killSpy.treeKilled = true;
    },
  };
  return { adapter, killSpy };
}

describe("@mdl-tools/runtime nativeTesting (offline adversarial)", function () {
  it("statically discovers <TEST-REGISTER> without invoking Racket", function () {
    const src = `#lang mdl
<DEFINE T-A () <TEST-ASSERT T>>
<TEST-REGISTER "alpha" ,T-A>
<DEFINE TEST-BETA () <TEST-ASSERT T>>
`;
    const res = discoverTestsStaticDetailed(src, "/tmp/sample.mdl");
    assert.deepEqual(
      res.tests.map((t) => [t.name, t.candidateKind]),
      [
        ["alpha", "test-register"],
        ["TEST-BETA", "define-test"],
      ]
    );
  });

  it("rejects malformed frames, incomplete EOF, and contradictory terminal outcomes", async function () {
    // 1. Incomplete frame at EOF
    const mockEof = makeMockAdapter({
      onRun(emitStdout, _err, exit) {
        emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        emitStdout(Buffer.from("Content-Length: 50\r\n\r\n{\"event\":", "utf8"));
        exit(0);
      },
    });
    const rEof = await runTestProtocolRequest(
      { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/a.mdl", testName: "a" },
      {},
      mockEof.adapter,
      () => "/usr/bin/racket"
    );
    assert.equal(rEof.protocolError?.status, "infrastructure-failure");

    // 2. Contradictory passing terminal frame with non-zero exit code
    const mockContra = makeMockAdapter({
      onRun(emitStdout, _err, exit) {
        emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        emitStdout(Buffer.from("Content-Length: 10\r\n\r\n{}", "utf8"));
        exit(2);
      },
    });
    const rContra = await runTestProtocolRequest(
      { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/a.mdl", testName: "a" },
      {},
      mockContra.adapter,
      () => "/usr/bin/racket"
    );
    assert.equal(rContra.protocolError?.status, "infrastructure-failure");
  });

  it("enforces independent initTimeoutMs and terminates process tree", async function () {
    const mockHang = makeMockAdapter({
      onRun(emitStdout, _err, exit, spy) {
        emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        // Never emits testStarted; exit when tree killed
        const check = setInterval(() => {
          if (spy.treeKilled) {
            clearInterval(check);
            exit(null, "SIGKILL");
          }
        }, 5);
      },
    });
    const r = await runTestProtocolRequest(
      { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/a.mdl", testName: "a" },
      { timeouts: { initTimeoutMs: 40, testTimeoutMs: 5000, overallTimeoutMs: 5000, cleanupTimeoutMs: 500 } },
      mockHang.adapter,
      () => "/usr/bin/racket"
    );
    assert.equal(r.protocolError?.status, "timeout");
    assert.ok(r.protocolError?.message.includes("before testStarted"));
    assert.equal(mockHang.killSpy.treeKilled, true);
  });

  it("detects stale execution plan when file changes between inventory and run", async function () {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-native-stale-"));
    try {
      const f = path.join(tmp, "a.test.mdl");
      fs.writeFileSync(f, '#lang mdl\n<DEFINE T () T>\n<TEST-REGISTER "a" ,T>\n', "utf8");
      const plan = buildNativeTestPlan(
        [
          {
            file: f,
            relativeFile: "a.test.mdl",
            initDurationMs: 1,
            sourceSha256: "0000000000000000000000000000000000000000000000000000000000000000",
            tests: [
              {
                identity: {
                  workspaceRoot: tmp,
                  canonicalFile: f,
                  relativeFile: "a.test.mdl",
                  testName: "a",
                },
                registrationIndex: 0,
              },
            ],
            staticOnlyCandidates: [],
            duplicateNames: [],
          },
        ],
        { workspaceRoot: tmp }
      );
      const res = await executeNativeTestPlan(plan, {
        capabilities: {
          racketPath: "/usr/bin/racket",
          racketVersion: "9.3",
          vmKind: "cs",
          langMdlSupported: true,
          loaderSupported: true,
          testSupported: true,
          testProtocolVersions: ["1.0"],
        },
      });
      assert.equal(res.outcomes[0].status, "stale-plan");
      assert.equal(res.summary.stale, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles empty discoveries with --name as missing and propagates duplicateNames (F#2, F#3)", async function () {
    const plan = buildNativeTestPlan([], {
      workspaceRoot: "/tmp/ws",
      names: ["missing-one"],
    });
    assert.equal(plan.items[0].missing, true);
    const res = await executeNativeTestPlan(plan, {
      capabilities: {
        racketPath: "/usr/bin/racket",
        racketVersion: "9.3",
        vmKind: "cs",
        langMdlSupported: true,
        loaderSupported: true,
        testSupported: true,
        testProtocolVersions: ["1.0"],
      },
    });
    assert.equal(res.outcomes[0].status, "missing");
    assert.equal(res.summary.missing, 1);

    const dupPlan = buildNativeTestPlan(
      [
        {
          file: "/tmp/ws/dup.mdl",
          relativeFile: "dup.mdl",
          initDurationMs: 1,
          sourceSha256: "abc",
          tests: [],
          staticOnlyCandidates: [],
          duplicateNames: ["dup-test"],
        },
      ],
      { workspaceRoot: "/tmp/ws" }
    );
    assert.equal(dupPlan.duplicateIdentities.length, 1);
  });
});

const runLive = Boolean(process.env.MDL_RACKET_DIR) || process.env.MDL_REQUIRE_TESTING === "1";

describe("@mdl-tools/runtime nativeTesting (real MDL-Racket runtime)", function () {
  this.timeout(30_000);

  it("discovers and executes selected native tests in fresh processes", async function () {
    if (!runLive) {
      this.skip();
      return;
    }
    const runtime = { mdlRacketPath: process.env.MDL_RACKET_DIR };
    const probe = await probeRuntime(runtime);
    assert.equal(probe.ok, true, probe.message);
    assert.equal(probe.capabilities?.testSupported, true, "testSupported must be true");

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-native-live-"));
    try {
      const f = path.join(tmp, "suite.test.mdl");
      const sentinel = path.join(tmp, "unselected-ran.txt");
      fs.writeFileSync(
        f,
        `#lang mdl
<DEFINE T-PASS () <TEST-ASSERT-EQ 5 <+ 2 3>>>
<DEFINE T-FAIL () <TEST-ASSERT-EQ 1 2 "bad">>
<DEFINE T-OTHER () <OPEN "PRINT" ${JSON.stringify(sentinel)}> <TEST-ASSERT T>>
<TEST-REGISTER "pass-one" ,T-PASS>
<TEST-REGISTER "fail-one" ,T-FAIL>
<TEST-REGISTER "other-one" ,T-OTHER>
`,
        "utf8"
      );
      const disc = await discoverNativeTestsRuntime({ workspaceRoot: tmp, entryFile: f, runtime });
      assert.equal(disc.error, undefined);
      assert.equal(disc.tests.length, 3);

      const plan = buildNativeTestPlan([disc], {
        workspaceRoot: tmp,
        names: ["pass-one", "fail-one"],
      });
      const res = await executeNativeTestPlan(plan, { runtime, capabilities: probe.capabilities });
      assert.equal(res.summary.total, 2);
      assert.equal(res.summary.passed, 1);
      assert.equal(res.summary.failed, 1);
      assert.equal(fs.existsSync(sentinel), false, "unselected test must not run");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
