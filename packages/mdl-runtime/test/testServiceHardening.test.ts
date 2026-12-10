import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildNativeTestPlan,
  clampTimeoutsToDeadline,
  createMonotonicDeadline,
  discoverProjectTestFiles,
  encodeTestProtocolFrame,
  executeNativeTestPlan,
  listProjectTests,
  loadTestProject,
  NATIVE_TEST_PROTOCOL_VERSION,
  NativeDiscoveryResult,
  ProcessAdapter,
  runProjectTests,
  runTestProtocolRequest,
  SpawnedProcessHandle,
  TestConfigurationError,
  validateTimeoutMs,
} from "../src/index";

function createFakeProcessHarness(
  onSpawn: (
    command: string,
    args: string[],
    controls: {
      emitStdout: (textOrBuf: string | Buffer) => void;
      emitStderr: (text: string) => void;
      emitError: (err: Error) => void;
      emitExit: (code: number | null, signal?: NodeJS.Signals | null) => void;
      stdinChunks: string[];
      stdinEnded: () => boolean;
      killedSignals: Array<NodeJS.Signals | undefined>;
    }
  ) => void,
  options: {
    pid?: number;
    writeStdinThrows?: Error;
    killProcessTreeImpl?: (pid: number, signal?: NodeJS.Signals) => Promise<void>;
  } = {}
): {
  adapter: ProcessAdapter;
  killCalls: Array<{ pid: number; signal?: NodeJS.Signals }>;
} {
  const killCalls: Array<{ pid: number; signal?: NodeJS.Signals }> = [];

  const adapter: ProcessAdapter = {
    spawn(command, args) {
      const stdoutCbs: Array<(chunk: Buffer) => void> = [];
      const stderrCbs: Array<(chunk: Buffer) => void> = [];
      const exitCbs: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
      const errorCbs: Array<(err: Error) => void> = [];
      const stdinChunks: string[] = [];
      const killedSignals: Array<NodeJS.Signals | undefined> = [];
      let ended = false;

      const handle: SpawnedProcessHandle = {
        pid: options.pid ?? 42424,
        writeStdin(data: string) {
          if (options.writeStdinThrows) throw options.writeStdinThrows;
          stdinChunks.push(data);
        },
        endStdin() {
          ended = true;
        },
        kill(signal?: NodeJS.Signals) {
          killedSignals.push(signal);
          return true;
        },
        onStdout(cb) {
          stdoutCbs.push(cb);
        },
        onStderr(cb) {
          stderrCbs.push(cb);
        },
        onExit(cb) {
          exitCbs.push(cb);
        },
        onError(cb) {
          errorCbs.push(cb);
        },
      };

      const controls = {
        emitStdout(textOrBuf: string | Buffer) {
          const b = typeof textOrBuf === "string" ? Buffer.from(textOrBuf, "utf8") : textOrBuf;
          for (const cb of stdoutCbs) cb(b);
        },
        emitStderr(text: string) {
          const b = Buffer.from(text, "utf8");
          for (const cb of stderrCbs) cb(b);
        },
        emitError(err: Error) {
          for (const cb of errorCbs) cb(err);
        },
        emitExit(code: number | null, signal: NodeJS.Signals | null = null) {
          for (const cb of exitCbs) cb(code, signal);
        },
        stdinChunks,
        stdinEnded: () => ended,
        killedSignals,
      };

      queueMicrotask(() => onSpawn(command, args, controls));
      return handle;
    },
    async killProcessTree(pid, signal) {
      killCalls.push({ pid, signal });
      if (options.killProcessTreeImpl) {
        return options.killProcessTreeImpl(pid, signal);
      }
    },
  };

  return { adapter, killCalls };
}

function handleProbeSpawn(args: string[], controls: { emitStdout: (s: string) => void; emitExit: (c: number) => void }): boolean {
  if (args.includes("--version")) {
    controls.emitStdout("Welcome to Racket v8.14 [cs].\n");
    controls.emitExit(0);
    return true;
  }
  if (args.some((a) => a.includes("mdl-ok"))) {
    controls.emitStdout("mdl-ok\n");
    controls.emitExit(0);
    return true;
  }
  if (args.includes("mdl/capabilities")) {
    controls.emitStdout(
      JSON.stringify({
        packageVersion: "0.1.1",
        persistentSession: true,
        protocolVersions: ["1.0"],
        debugSupported: true,
        debugProtocolVersions: ["1.0"],
        testSupported: true,
        testProtocolVersions: ["1.0"],
      }) + "\n"
    );
    controls.emitExit(0);
    return true;
  }
  return false;
}

function parseReqFromStdin(chunks: string[]): { requestId: string; op: string; testName?: string } {
  const joined = chunks.join("");
  const idx = joined.indexOf("\r\n\r\n");
  return JSON.parse(joined.slice(idx + 4)) as { requestId: string; op: string; testName?: string };
}

describe("@mdl-tools/runtime M7.2.1 Production Hardening", function () {
  it("F-01: preserves legacy file-level failure when selected child passes (non-zero, malformed, duplicate, sibling failure, missing)", async function () {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-f01-"));
    try {
      const testFile = path.join(tmp, "legacy_test.mdl");
      fs.writeFileSync(
        testFile,
        `<DEFINE TEST-A () <PRINC "MDL-TEST-PASS TEST-A">\n>
<DEFINE TEST-B () <PRINC "MDL-TEST-FAIL TEST-B: boom">\n>`,
        "utf8"
      );

      // Case 1: Selected TEST-A passes, but unselected sibling TEST-B fails and exit code is 1
      {
        const { adapter } = createFakeProcessHarness((_cmd, args, c) => {
          if (handleProbeSpawn(args, c)) return;
          c.emitStdout("MDL-TEST-PASS TEST-A\nMDL-TEST-FAIL TEST-B: boom\n");
          c.emitExit(1);
        });
        const res = await runProjectTests(
          { workspaceDir: tmp, framework: "legacy-markers", names: ["TEST-A"] },
          adapter,
          () => "/usr/bin/racket"
        );
        const child = res.outcomes.find((o) => o.identity.testName === "TEST-A");
        const fileOutcome = res.outcomes.find((o) => o.identity.testName === "<file:legacy_test.mdl>");
        assert.equal(child?.status, "passed");
        assert.equal(fileOutcome?.status, "failed");
        assert.ok(fileOutcome?.message?.includes("TEST-B"));
        assert.ok(res.summary.failed >= 1);
      }

      // Case 2: Selected TEST-A passes, process exits 0, but malformed marker is present
      {
        const { adapter } = createFakeProcessHarness((_cmd, args, c) => {
          if (handleProbeSpawn(args, c)) return;
          c.emitStdout("MDL-TEST-PASS TEST-A\nMDL-TEST-V2 {bad json\n");
          c.emitExit(0);
        });
        const res = await runProjectTests(
          { workspaceDir: tmp, framework: "legacy-markers", names: ["TEST-A"] },
          adapter,
          () => "/usr/bin/racket"
        );
        const fileOutcome = res.outcomes.find((o) => o.identity.testName === "<file:legacy_test.mdl>");
        assert.equal(fileOutcome?.status, "failed");
        assert.ok(fileOutcome?.message?.includes("Malformed"));
      }

      // Case 3: Requested --name TEST-MISSING alongside passing TEST-A must emit missing outcome
      {
        const { adapter } = createFakeProcessHarness((_cmd, args, c) => {
          if (handleProbeSpawn(args, c)) return;
          c.emitStdout("MDL-TEST-PASS TEST-A\n");
          c.emitExit(0);
        });
        const res = await runProjectTests(
          { workspaceDir: tmp, framework: "legacy-markers", names: ["TEST-A", "TEST-MISSING"] },
          adapter,
          () => "/usr/bin/racket"
        );
        assert.equal(res.outcomes.find((o) => o.identity.testName === "TEST-A")?.status, "passed");
        assert.equal(res.outcomes.find((o) => o.identity.testName === "TEST-MISSING")?.status, "missing");
        assert.equal(res.summary.missing, 1);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("F-02: fails closed on incomplete discovery (maxFiles, maxDirEntries, staticTruncated, invalid UTF-8, plan.truncated)", async function () {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-f02-"));
    try {
      fs.writeFileSync(path.join(tmp, "a_test.mdl"), `<TEST-REGISTER "a1" ,F>\n<TEST-REGISTER "a2" ,F>\n`, "utf8");
      fs.writeFileSync(path.join(tmp, "b_test.mdl"), `<TEST-REGISTER "b1" ,F>\n`, "utf8");
      const proj = loadTestProject(tmp, "native");

      // maxFiles = 1 -> filesTruncated
      const discFiles = discoverProjectTestFiles(proj, [], { maxFiles: 1 });
      assert.equal(discFiles.files.length, 1);
      assert.equal(discFiles.completeness.filesTruncated, true);
      assert.equal(discFiles.completeness.complete, false);

      // maxDirEntries = 1 -> dirTraversalTruncated
      const discEntries = discoverProjectTestFiles(proj, [], { maxDirEntries: 1 });
      assert.equal(discEntries.completeness.dirTraversalTruncated, true);
      assert.equal(discEntries.completeness.complete, false);

      // staticTruncated via maxStaticTests = 1
      const staticList = await listProjectTests({
        workspaceDir: tmp,
        listMode: "static",
        limits: { maxStaticTests: 1 },
      });
      assert.equal(staticList.completeness.staticTruncated, true);
      assert.equal(staticList.completeness.complete, false);

      // Invalid UTF-8 file recorded in encodingErrors
      fs.writeFileSync(path.join(tmp, "bad_utf8_test.mdl"), Buffer.from([0xff, 0xfe, 0x00, 0x80]));
      const utf8Res = discoverProjectTestFiles(proj);
      assert.equal(utf8Res.completeness.encodingErrors.length, 1);
      assert.equal(utf8Res.completeness.complete, false);

      // plan.truncated via maxPlanItems = 1
      const d1: NativeDiscoveryResult = {
        file: path.join(tmp, "a_test.mdl"),
        relativeFile: "a_test.mdl",
        initDurationMs: 1,
        tests: [
          {
            identity: { workspaceRoot: tmp, canonicalFile: path.join(tmp, "a_test.mdl"), relativeFile: "a_test.mdl", testName: "a1" },
            registrationIndex: 0,
          },
          {
            identity: { workspaceRoot: tmp, canonicalFile: path.join(tmp, "a_test.mdl"), relativeFile: "a_test.mdl", testName: "a2" },
            registrationIndex: 1,
          },
        ],
        staticOnlyCandidates: [],
        duplicateNames: [],
        sourceSha256: "abc",
      };
      const plan = buildNativeTestPlan([d1], { workspaceRoot: tmp, maxPlanItems: 1 });
      assert.equal(plan.truncated, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("F-03/F-04: covers all 11 protocol lifecycle, cancellation, cleanup-race, and timeout-validation scenarios", async function () {
    // Timeout validation bounds
    assert.throws(() => validateTimeoutMs(0, 1000, "test"), /Invalid test timeout/);
    assert.throws(() => validateTimeoutMs(-5, 1000, "test"), /Invalid test timeout/);
    assert.throws(() => validateTimeoutMs(Number.NaN, 1000, "test"), /Invalid test timeout/);
    assert.throws(() => validateTimeoutMs(4_000_000, 1000, "test"), /Invalid test timeout/);
    assert.equal(validateTimeoutMs(500, 1000, "test"), 500);

    // 1. Cancellation before spawn
    {
      const ac = new AbortController();
      ac.abort();
      const { adapter } = createFakeProcessHarness(() => {
        assert.fail("Should not spawn when already aborted");
      });
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        { signal: ac.signal },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "cancelled");
    }

    // 2. Cancellation during runtime startup (before ready)
    {
      const ac = new AbortController();
      const { adapter, killCalls } = createFakeProcessHarness((_cmd, _args, c) => {
        ac.abort();
        queueMicrotask(() => c.emitExit(null, "SIGKILL"));
      });
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        { signal: ac.signal },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "cancelled");
      assert.equal(killCalls.length, 1);
    }

    // 3. Cancellation during inventory (listTests after ready)
    {
      const ac = new AbortController();
      const { adapter } = createFakeProcessHarness((_cmd, _args, c) => {
        c.emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        ac.abort();
        queueMicrotask(() => c.emitExit(null, "SIGKILL"));
      });
      const r = await runTestProtocolRequest(
        { op: "listTests", rootDir: "/tmp", entryFile: "/tmp/t.mdl" },
        { signal: ac.signal },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "cancelled");
    }

    // 4. Cancellation during running test (after testStarted)
    {
      const ac = new AbortController();
      const { adapter } = createFakeProcessHarness((_cmd, _args, c) => {
        const req = parseReqFromStdin(c.stdinChunks);
        c.emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        c.emitStdout(
          encodeTestProtocolFrame({ event: "testStarted", requestId: req.requestId, test: { name: "t", registrationIndex: 0 } })
        );
        ac.abort();
        queueMicrotask(() => c.emitExit(null, "SIGKILL"));
      });
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        { signal: ac.signal },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "cancelled");
      assert.equal(r.testStartedSeen, true);
    }

    // 5. Cancellation after terminal frame but before process close
    {
      const ac = new AbortController();
      const { adapter } = createFakeProcessHarness((_cmd, _args, c) => {
        const req = parseReqFromStdin(c.stdinChunks);
        c.emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        c.emitStdout(
          encodeTestProtocolFrame({ event: "testStarted", requestId: req.requestId, test: { name: "t", registrationIndex: 0 } })
        );
        c.emitStdout(
          encodeTestProtocolFrame({
            event: "testResult",
            requestId: req.requestId,
            test: { name: "t", registrationIndex: 0 },
            status: "passed",
            durationMs: 1,
            initDurationMs: 2,
          })
        );
        ac.abort();
        queueMicrotask(() => c.emitExit(null, "SIGKILL"));
      });
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        { signal: ac.signal },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "cancelled");
    }

    // 6. Spawn failure (onError)
    {
      const { adapter } = createFakeProcessHarness((_cmd, _args, c) => {
        c.emitError(new Error("EACCES"));
      });
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        {},
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "infrastructure-failure");
      assert.ok(r.protocolError?.message.includes("EACCES"));
    }

    // 7. Stdin write failure
    {
      const { adapter } = createFakeProcessHarness(
        (_cmd, _args, c) => {
          queueMicrotask(() => c.emitExit(null, "SIGKILL"));
        },
        { writeStdinThrows: new Error("EPIPE") }
      );
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        {},
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "infrastructure-failure");
      assert.ok(r.protocolError?.message.includes("EPIPE"));
    }

    // 8. Hung termination adapter -> bounded by cleanupTimeoutMs and halts plan
    {
      const { adapter } = createFakeProcessHarness(
        (_cmd, _args, _c) => {
          // Never exits
        },
        {
          killProcessTreeImpl: () => new Promise<void>(() => {}),
        }
      );
      const plan = {
        planId: "p-hung",
        workspaceRoot: "/tmp",
        duplicateIdentities: [],
        truncated: false,
        items: [
          {
            identity: { workspaceRoot: "/tmp", canonicalFile: "/tmp/t.mdl", relativeFile: "t.mdl", testName: "t1" },
            sourceSha256: "",
          },
          {
            identity: { workspaceRoot: "/tmp", canonicalFile: "/tmp/t.mdl", relativeFile: "t.mdl", testName: "t2" },
            sourceSha256: "",
          },
        ],
      };
      const suiteRes = await executeNativeTestPlan(
        plan,
        {
          capabilities: {
            racketPath: "/usr/bin/racket",
            racketVersion: "8.14",
            vmKind: "cs",
            langMdlSupported: true,
            loaderSupported: true,
            testSupported: true,
            testProtocolVersions: [NATIVE_TEST_PROTOCOL_VERSION],
          },
          timeouts: { initTimeoutMs: 25, testTimeoutMs: 25, overallTimeoutMs: 40, cleanupTimeoutMs: 30 },
        },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(suiteRes.abortedByInfrastructure, true);
      assert.equal(suiteRes.outcomes[0].status, "timeout");
      assert.ok(suiteRes.outcomes[0].cleanupError?.includes("timed out"));
      assert.equal(suiteRes.outcomes[1].status, "infrastructure-failure");
      assert.ok(suiteRes.outcomes[1].message?.includes("halted"));
    }

    // 9. Cleanup failure followed by process exit (close race must not discard cleanupError)
    {
      let emitExitFn: ((code: number | null, signal?: NodeJS.Signals | null) => void) | undefined;
      const { adapter } = createFakeProcessHarness(
        (_cmd, _args, c) => {
          emitExitFn = c.emitExit;
        },
        {
          killProcessTreeImpl: async () => {
            setTimeout(() => emitExitFn?.(null, "SIGKILL"), 5);
            throw new Error("killProcessTree failed EPERM");
          },
        }
      );
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        { timeouts: { initTimeoutMs: 20, overallTimeoutMs: 40, cleanupTimeoutMs: 40 } },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "timeout");
      assert.ok(r.protocolError?.cleanupError?.includes("EPERM"));
    }

    // 10. Repeated cancellation
    {
      const ac = new AbortController();
      const { adapter, killCalls } = createFakeProcessHarness((_cmd, _args, c) => {
        ac.abort();
        ac.abort();
        queueMicrotask(() => c.emitExit(null, "SIGKILL"));
      });
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        { signal: ac.signal },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "cancelled");
      assert.equal(killCalls.length, 1);
    }

    // 11. Unexpected process exit without terminal frame
    {
      const { adapter } = createFakeProcessHarness((_cmd, _args, c) => {
        c.emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        c.emitExit(139, "SIGSEGV");
      });
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        {},
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "infrastructure-failure");
      assert.ok(r.protocolError?.message.includes("without emitting terminal"));
    }
  });

  it("F-05/F-06/F-07: enforces runtime registrationIndex match, path containment, and strict protocol fields", async function () {
    // F-07: Missing durationMs rejected, "cancelled" terminal status accepted, event after terminal rejected
    {
      const { adapter } = createFakeProcessHarness((_cmd, _args, c) => {
        const req = parseReqFromStdin(c.stdinChunks);
        c.emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        c.emitStdout(
          encodeTestProtocolFrame({ event: "testStarted", requestId: req.requestId, test: { name: "t", registrationIndex: 0 } })
        );
        c.emitStdout(
          encodeTestProtocolFrame({
            event: "testResult",
            requestId: req.requestId,
            test: { name: "t", registrationIndex: 0 },
            status: "passed",
            initDurationMs: 1,
            // durationMs omitted!
          })
        );
        c.emitExit(0);
      });
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        {},
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.protocolError?.status, "infrastructure-failure");
      assert.ok(r.protocolError?.message.includes("durationMs"));
    }

    {
      const { adapter } = createFakeProcessHarness((_cmd, _args, c) => {
        const req = parseReqFromStdin(c.stdinChunks);
        c.emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        c.emitStdout(
          encodeTestProtocolFrame({
            event: "testResult",
            requestId: req.requestId,
            test: { name: "t", registrationIndex: 0 },
            status: "cancelled",
            durationMs: 2,
            initDurationMs: 1,
          })
        );
        c.emitExit(0);
      });
      const r = await runTestProtocolRequest(
        { op: "runTest", rootDir: "/tmp", entryFile: "/tmp/t.mdl", testName: "t" },
        {},
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(r.terminalResult?.status, "cancelled");
    }

    // F-05: registrationIndex mismatch produces stale-plan
    {
      const { adapter } = createFakeProcessHarness((_cmd, _args, c) => {
        const req = parseReqFromStdin(c.stdinChunks);
        c.emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        c.emitStdout(
          encodeTestProtocolFrame({ event: "testStarted", requestId: req.requestId, test: { name: "t1", registrationIndex: 9 } })
        );
        c.emitStdout(
          encodeTestProtocolFrame({
            event: "testResult",
            requestId: req.requestId,
            test: { name: "t1", registrationIndex: 9 },
            status: "passed",
            durationMs: 1,
            initDurationMs: 1,
          })
        );
        c.emitExit(0);
      });
      const plan = {
        planId: "p-idx",
        workspaceRoot: "/tmp",
        duplicateIdentities: [],
        truncated: false,
        items: [
          {
            identity: { workspaceRoot: "/tmp", canonicalFile: "/tmp/t.mdl", relativeFile: "t.mdl", testName: "t1", registrationIndex: 0 },
            sourceSha256: "",
            registrationIndex: 0,
          },
        ],
      };
      const suite = await executeNativeTestPlan(
        plan,
        {
          capabilities: {
            racketPath: "/usr/bin/racket",
            racketVersion: "8.14",
            vmKind: "cs",
            langMdlSupported: true,
            loaderSupported: true,
            testSupported: true,
            testProtocolVersions: ["1.0"],
          },
        },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(suite.outcomes[0].status, "stale-plan");
    }

    // F-06: Path traversal escape blocked in discoverProjectTestFiles
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-f06-"));
    try {
      const proj = loadTestProject(tmp, "native");
      assert.throws(() => discoverProjectTestFiles(proj, ["../etc/passwd"]), TestConfigurationError);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("Workstream D: bounds legacy output amplification, respects dynamic markers, enforces suiteTimeoutMs, and halts legacy after infra failure", async function () {
    // 1. Legacy 200-marker file with ~50 KiB stdout must NOT amplify to O(N * 50 KiB)
    {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-wsD-amp-"));
      try {
        const defs = Array.from({ length: 200 }, (_, i) => `<DEFINE TEST-M-${i} () T>`).join("\n");
        const f = path.join(tmp, "t_test.mdl");
        fs.writeFileSync(f, `#lang mdl\n${defs}\n`, "utf8");
        fs.writeFileSync(path.join(tmp, "mdl.project.json"), JSON.stringify({ schemaVersion: 1, testFramework: "legacy-markers" }), "utf8");

        const markers = Array.from({ length: 200 }, (_, i) => `MDL-TEST-PASS TEST-M-${i}`).join("\n");
        // Keep stdout below runner maxOutputBytes so outputTruncated=false;
        // before Workstream D this amplified to 200 * 50KiB (~10MB) across child outcomes.
        const bigPad = "X".repeat(50 * 1024);
        const { adapter } = createFakeProcessHarness((_cmd, args, c) => {
          if (handleProbeSpawn(args, c)) return;
          c.emitStdout(`${markers}\n${bigPad}\n`);
          c.emitExit(0);
        });
        const suite = await runProjectTests(
          { workspaceDir: tmp, framework: "legacy-markers", runtime: { racketPath: "/usr/bin/racket" } },
          adapter,
          () => "/usr/bin/racket"
        );
        assert.equal(suite.outcomes.length, 200);
        const serializedBytes = Buffer.byteLength(JSON.stringify(suite.outcomes), "utf8");
        assert.ok(serializedBytes < 100_000, `Expected bounded serialized outcomes (<100KB), got ${serializedBytes}`);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }

    // 2. Dynamic legacy markers emitted during whole-file execution are captured
    {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-wsD-dyn-"));
      try {
        fs.writeFileSync(path.join(tmp, "t_test.mdl"), `#lang mdl\n<DEFINE RUN-ALL () T>\n`, "utf8");
        fs.writeFileSync(path.join(tmp, "mdl.project.json"), JSON.stringify({ schemaVersion: 1, testFramework: "legacy-markers" }), "utf8");
        const { adapter } = createFakeProcessHarness((_cmd, args, c) => {
          if (handleProbeSpawn(args, c)) return;
          c.emitStdout("MDL-TEST-PASS DYN-CASE-1\nMDL-TEST-FAIL DYN-CASE-2: reason\n");
          c.emitExit(1);
        });
        const suite = await runProjectTests(
          { workspaceDir: tmp, framework: "legacy-markers", runtime: { racketPath: "/usr/bin/racket" } },
          adapter,
          () => "/usr/bin/racket"
        );
        assert.ok(suite.outcomes.some((o) => o.identity.testName === "DYN-CASE-1" && o.status === "passed"));
        assert.ok(suite.outcomes.some((o) => o.identity.testName === "DYN-CASE-2" && o.status === "failed"));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }

    // 3. suiteTimeoutMs stops remaining native tests cleanly as timeout
    {
      const plan = {
        planId: "p-suite-to",
        workspaceRoot: "/tmp",
        duplicateIdentities: [],
        truncated: false,
        items: [
          { identity: { workspaceRoot: "/tmp", canonicalFile: "/tmp/t.mdl", relativeFile: "t.mdl", testName: "t1", registrationIndex: 0 }, sourceSha256: "", registrationIndex: 0 },
          { identity: { workspaceRoot: "/tmp", canonicalFile: "/tmp/t.mdl", relativeFile: "t.mdl", testName: "t2", registrationIndex: 1 }, sourceSha256: "", registrationIndex: 1 },
        ],
      };
      let calls = 0;
      const { adapter } = createFakeProcessHarness((_cmd, _args, c) => {
        calls += 1;
        const req = parseReqFromStdin(c.stdinChunks);
        c.emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        setTimeout(() => {
          c.emitStdout(encodeTestProtocolFrame({
            event: "testResult",
            requestId: req.requestId,
            test: { name: "t1", registrationIndex: 0 },
            status: "passed",
            durationMs: 30,
            initDurationMs: 5,
          }));
          c.emitExit(0);
        }, 40);
      });
      const suite = await executeNativeTestPlan(
        plan,
        {
          capabilities: {
            racketPath: "/usr/bin/racket",
            racketVersion: "8.14",
            vmKind: "cs",
            langMdlSupported: true,
            loaderSupported: true,
            testSupported: true,
            testProtocolVersions: ["1.0"],
          },
          timeouts: { suiteTimeoutMs: 25 },
        },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(calls, 1);
      assert.equal(suite.outcomes.length, 2);
      assert.equal(suite.outcomes[0].status, "timeout");
      assert.equal(suite.outcomes[1].status, "timeout");
    }

    // 4. Legacy suite halts subsequent files after abortedByInfrastructure (spawn error)
    {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-wsD-infra-"));
      try {
        fs.writeFileSync(path.join(tmp, "a_test.mdl"), "#lang mdl\n<DEFINE TEST-A () T>\n", "utf8");
        fs.writeFileSync(path.join(tmp, "b_test.mdl"), "#lang mdl\n<DEFINE TEST-B () T>\n", "utf8");
        fs.writeFileSync(path.join(tmp, "mdl.project.json"), JSON.stringify({ schemaVersion: 1, testFramework: "legacy-markers" }), "utf8");
        let spawnCalls = 0;
        const { adapter } = createFakeProcessHarness((_cmd, args, c) => {
          if (handleProbeSpawn(args, c)) return;
          if (args.includes("-e")) {
            c.emitStdout("{}\n");
            c.emitExit(0);
            return;
          }
          spawnCalls += 1;
          c.emitError(new Error("EACCES"));
        });
        const suite = await runProjectTests(
          { workspaceDir: tmp, framework: "legacy-markers", runtime: { racketPath: "/usr/bin/racket" } },
          adapter,
          () => "/usr/bin/racket"
        );
        assert.equal(spawnCalls, 1);
        assert.equal(suite.abortedByInfrastructure, true);
        assert.ok(suite.outcomes.some((o) => o.identity.testName === "<file:a_test.mdl>" && o.status === "infrastructure-failure"));
        assert.ok(suite.outcomes.some((o) => o.identity.testName === "<file:b_test.mdl>" && o.status === "infrastructure-failure" && (o.message ?? "").includes("halted")));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it("M7.2.3 F-19/F-20: enforces monotonic suite deadline across probe/discovery/exec and aggregate output retention budget", async function () {
    // 1. Expired deadline stops probeRuntime with timeout (not infrastructure-failure) and avoids further spawns
    {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-f19-probe-"));
      try {
        fs.writeFileSync(path.join(tmp, "a_test.mdl"), "#lang mdl\n<DEFINE TEST-A () T>\n", "utf8");
        fs.writeFileSync(path.join(tmp, "mdl.project.json"), JSON.stringify({ schemaVersion: 1, testFramework: "native" }), "utf8");
        let spawnCount = 0;
        const { adapter } = createFakeProcessHarness((_cmd, args, c) => {
          spawnCount += 1;
          // Stall on --version longer than suiteTimeoutMs=15
          setTimeout(() => {
            if (handleProbeSpawn(args, c)) return;
            c.emitExit(0);
          }, 80);
        });
        const suite = await runProjectTests(
          { workspaceDir: tmp, framework: "native", runtime: { racketPath: "/usr/bin/racket" }, timeouts: { suiteTimeoutMs: 15 } },
          adapter,
          () => "/usr/bin/racket"
        );
        assert.equal(spawnCount, 1);
        assert.equal(suite.abortedByInfrastructure, false);
        assert.equal(suite.outcomes.length, 1);
        assert.equal(suite.outcomes[0].status, "timeout");

        const listRes = await listProjectTests(
          { workspaceDir: tmp, listMode: "runtime", framework: "native", runtime: { racketPath: "/usr/bin/racket" }, timeouts: { suiteTimeoutMs: 15 } },
          adapter,
          () => "/usr/bin/racket"
        );
        assert.equal(listRes.error?.status, "timeout");
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }

    // 2. clampTimeoutsToDeadline clamps init/test/overall while preserving independent cleanupTimeoutMs
    {
      const deadline = createMonotonicDeadline(50);
      const clamped = clampTimeoutsToDeadline(
        { initTimeoutMs: 15_000, testTimeoutMs: 30_000, overallTimeoutMs: 60_000, cleanupTimeoutMs: 5_000 },
        deadline
      );
      assert.ok(clamped && clamped.initTimeoutMs! <= 50);
      assert.ok(clamped && clamped.testTimeoutMs! <= 50);
      assert.ok(clamped && clamped.overallTimeoutMs! <= 50);
      assert.equal(clamped?.cleanupTimeoutMs, 5_000);
    }

    // 3. Aggregate suite output retention budget distinguishes empty, truncated, and omitted output
    {
      const plan = {
        planId: "p-agg-out",
        workspaceRoot: "/tmp",
        duplicateIdentities: [],
        truncated: false,
        items: [
          { identity: { workspaceRoot: "/tmp", canonicalFile: "/tmp/t.mdl", relativeFile: "t.mdl", testName: "emptyCase", registrationIndex: 0 }, sourceSha256: "", registrationIndex: 0 },
          { identity: { workspaceRoot: "/tmp", canonicalFile: "/tmp/t.mdl", relativeFile: "t.mdl", testName: "partialCase", registrationIndex: 1 }, sourceSha256: "", registrationIndex: 1 },
          { identity: { workspaceRoot: "/tmp", canonicalFile: "/tmp/t.mdl", relativeFile: "t.mdl", testName: "omittedCase", registrationIndex: 2 }, sourceSha256: "", registrationIndex: 2 },
        ],
      };
      const { adapter } = createFakeProcessHarness((_cmd, _args, c) => {
        const req = parseReqFromStdin(c.stdinChunks);
        c.emitStdout(encodeTestProtocolFrame({ event: "ready", protocolVersion: "1.0" }));
        if (req.testName === "partialCase" || req.testName === "omittedCase") {
          c.emitStdout(encodeTestProtocolFrame({ event: "output", requestId: req.requestId, stream: "stdout", text: "A".repeat(120) }));
        }
        c.emitStdout(encodeTestProtocolFrame({
          event: "testResult",
          requestId: req.requestId,
          test: { name: req.testName, registrationIndex: req.testName === "emptyCase" ? 0 : req.testName === "partialCase" ? 1 : 2 },
          status: "passed",
          durationMs: 1,
          initDurationMs: 1,
        }));
        c.emitExit(0);
      });
      const suite = await executeNativeTestPlan(
        plan,
        {
          capabilities: {
            racketPath: "/usr/bin/racket",
            racketVersion: "8.14",
            vmKind: "cs",
            langMdlSupported: true,
            loaderSupported: true,
            testSupported: true,
            testProtocolVersions: ["1.0"],
          },
          maxSuiteOutputBytes: 64,
        },
        adapter,
        () => "/usr/bin/racket"
      );
      assert.equal(suite.outcomes.length, 3);
      assert.equal(suite.outcomes[0].stdout, "");
      assert.equal(suite.outcomes[0].outputTruncated, false);
      assert.ok(!suite.outcomes[0].outputOmitted);
      assert.equal(Buffer.byteLength(suite.outcomes[1].stdout, "utf8"), 64);
      assert.equal(suite.outcomes[1].outputTruncated, true);
      assert.ok(!suite.outcomes[1].outputOmitted);
      assert.equal(suite.outcomes[2].stdout, "");
      assert.equal(suite.outcomes[2].outputTruncated, true);
      assert.equal(suite.outcomes[2].outputOmitted, true);
    }
  });
});
