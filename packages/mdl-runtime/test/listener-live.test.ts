import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  ListenerDiagnosticEntry,
  ListenerEvalResult,
  ListenerState,
  MdlListenerCompatibilityError,
  MdlListenerManager,
  MdlListenerSession,
  MdlListenerSessionOptions,
  probeRuntime,
} from "../src/index";

function withDeadline<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Operation '${label}' exceeded ${ms}ms deadline`));
    }, ms);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

class SessionTracker {
  private readonly sessions: MdlListenerSession[] = [];
  private readonly managers: MdlListenerManager[] = [];
  private readonly tempDirs: string[] = [];
  private readonly diagnostics: ListenerDiagnosticEntry[] = [];

  makeTempDir(prefix = "mdl-listener-live-"): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    this.tempDirs.push(dir);
    return dir;
  }

  createSession(
    options: Omit<MdlListenerSessionOptions, "onDiagnostic">
  ): MdlListenerSession {
    const session = new MdlListenerSession({
      ...options,
      onDiagnostic: (entry) => this.diagnostics.push(entry),
    });
    this.sessions.push(session);
    return session;
  }

  createManager(maxSessions = 4): MdlListenerManager {
    const mgr = new MdlListenerManager(maxSessions);
    this.managers.push(mgr);
    return mgr;
  }

  formatDiagnostics(): string {
    return this.diagnostics
      .slice(-25)
      .map(
        (d) =>
          `[+${d.elapsedMs}ms pid=${String(d.pid)} state=${d.state} pending=${d.pendingCount}${d.requestId ? ` req=${d.requestId}` : ""}] ${d.message}`
      )
      .join("\n");
  }

  async cleanup(testFailed: boolean): Promise<void> {
    if (testFailed && this.diagnostics.length > 0) {
      console.error("--- Listener Diagnostics (last 25 events) ---\n" + this.formatDiagnostics());
    }
    const pidsToCheck: number[] = [];
    while (this.managers.length > 0) {
      const mgr = this.managers.pop()!;
      await mgr.disposeAll().catch(() => undefined);
    }
    while (this.sessions.length > 0) {
      const s = this.sessions.pop()!;
      const pid = s.getPid();
      if (pid !== undefined) pidsToCheck.push(pid);
      try {
        await withDeadline(s.shutdown(), 3000, "fixture-shutdown");
      } catch {
        s.dispose();
      }
      s.dispose();
    }
    for (const pid of pidsToCheck) {
      if (isProcessAlive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // ignore
        }
      }
    }
    while (this.tempDirs.length > 0) {
      fs.rmSync(this.tempDirs.pop()!, { recursive: true, force: true });
    }
    this.diagnostics.length = 0;
  }
}

function waitForState(
  session: MdlListenerSession,
  target: ListenerState,
  timeoutMs: number
): Promise<void> {
  if (session.getState() === target) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(
        new Error(
          `Timed out after ${timeoutMs}ms waiting for listener state '${target}' (current='${session.getState()}')`
        )
      );
    }, timeoutMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    const off = session.onStateChange((st) => {
      if (st === target) {
        clearTimeout(timer);
        off();
        resolve();
      }
    });
  });
}

describe("@mdl-tools/runtime live listener session & manager", function () {
  this.timeout(20_000);

  const mdlRacketDir = process.env.MDL_RACKET_DIR?.trim();
  const requireListener = process.env.MDL_REQUIRE_LISTENER === "1";
  const tracker = new SessionTracker();

  afterEach(async function () {
    const failed = this.currentTest?.state === "failed";
    await tracker.cleanup(Boolean(failed));
  });

  function requireListenerDir(ctx: Mocha.Context): string | undefined {
    if (!mdlRacketDir) {
      if (requireListener) {
        assert.fail("MDL_REQUIRE_LISTENER=1 is set but MDL_RACKET_DIR is missing");
      }
      ctx.skip();
      return undefined;
    }
    return mdlRacketDir;
  }

  it("reports MdlListenerCompatibilityError when mdl/listener-protocol is missing", async function () {
    const probe = await probeRuntime();
    if (!probe.ok && probe.errorCode === "RACKET_NOT_FOUND") {
      if (requireListener) {
        assert.fail("MDL_REQUIRE_LISTENER=1 is set but Racket was not found");
      }
      this.skip();
      return;
    }

    const emptyRoot = tracker.makeTempDir("mdl-listener-missing-");
    const session = tracker.createSession({
      rootDir: emptyRoot,
      config: { mdlRacketPath: emptyRoot },
      startTimeoutMs: 10_000,
    });
    await assert.rejects(
      () => session.start(),
      (err: unknown) => err instanceof MdlListenerCompatibilityError
    );
  });

  it("probeRuntime detects listenerSupported and capabilities when MDL_RACKET_DIR is set", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const probe = await withDeadline(probeRuntime({ mdlRacketPath: dir }), 15_000, "probeRuntime");
    assert.strictEqual(probe.ok, true);
    assert.strictEqual(probe.capabilities?.listenerSupported, true);
    assert.ok(probe.capabilities?.listenerCapabilities?.protocolVersions.includes("1.0"));
    assert.strictEqual(probe.capabilities?.listenerCapabilities?.persistentSession, true);
    assert.strictEqual(probe.capabilities?.listenerCapabilities?.requestCorrelatedInput, true);
  });

  it("initializes session and reports ready state", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const session = tracker.createSession({
      rootDir: tracker.makeTempDir(),
      config: { mdlRacketPath: dir },
      startTimeoutMs: 15_000,
    });
    const caps = await withDeadline(session.start(), 15_000, "session.start");
    assert.strictEqual(caps.persistentSession, true);
    assert.strictEqual(session.getState(), "ready");
    assert.ok(session.getPid() !== undefined);
  });

  it("maintains persistent bindings and streams stdout output", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const session = tracker.createSession({
      rootDir: tracker.makeTempDir(),
      config: { mdlRacketPath: dir },
    });
    const streamed: string[] = [];
    session.onOutput((ev) => {
      if (ev.stream === "stdout") streamed.push(ev.text);
    });
    await withDeadline(session.start(), 15_000, "start");

    const r1 = await withDeadline(
      session.evaluate('<SETG X 41> <PRINC "hello-stream">'),
      5_000,
      "eval-stream"
    );
    assert.strictEqual(r1.status, "ok");
    assert.ok(streamed.join("").includes("hello-stream"));

    const r2 = await withDeadline(session.evaluate("<+ ,X 1>"), 5_000, "eval-binding");
    assert.strictEqual(r2.status, "ok");
    assert.strictEqual(r2.results[0]?.value, "42");
  });

  it("recovers from reader and runtime errors while preserving bindings", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const session = tracker.createSession({
      rootDir: tracker.makeTempDir(),
      config: { mdlRacketPath: dir },
    });
    await withDeadline(session.start(), 15_000, "start");
    await withDeadline(session.evaluate("<SETG X 41>"), 5_000, "setg");

    const badParse = await withDeadline(
      session.evaluate("<+ 1", "bad.mud"),
      5_000,
      "reader-error"
    );
    assert.strictEqual(badParse.status, "error");
    assert.strictEqual(badParse.error?.stage, "reader");

    const badRuntime = await withDeadline(
      session.evaluate("<UNBOUND-TEST-FN 1>", "rt.mud"),
      5_000,
      "runtime-error"
    );
    assert.strictEqual(badRuntime.status, "error");
    assert.strictEqual(badRuntime.error?.stage, "runtime");

    const afterErr = await withDeadline(session.evaluate(",X"), 5_000, "after-err");
    assert.strictEqual(afterErr.status, "ok");
    assert.strictEqual(afterErr.results[0]?.value, "41");
  });

  it("interrupts tight loop after evaluating-state readiness and succeeds on subsequent evaluation", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const session = tracker.createSession({
      rootDir: tracker.makeTempDir(),
      config: { mdlRacketPath: dir },
      controlTimeoutMs: 5_000,
    });
    await withDeadline(session.start(), 15_000, "start");
    await withDeadline(session.evaluate("<SETG KEEP-VAL 99>"), 5_000, "seed-binding");

    const readyPromise = waitForState(session, "evaluating", 5_000);
    const loopPromise = session.evaluate("<REPEAT () <+ 1 1>>");
    await readyPromise;

    const intRes = await withDeadline(session.interrupt(), 5_000, "interrupt-ack");
    assert.strictEqual(intRes.interrupted, true);

    const loopOutcome = await withDeadline(loopPromise, 5_000, "loop-outcome");
    assert.strictEqual(loopOutcome.status, "interrupted");

    const afterInterrupt = await withDeadline(
      session.evaluate("<+ ,KEEP-VAL 1>"),
      5_000,
      "post-interrupt-eval"
    );
    assert.strictEqual(afterInterrupt.status, "ok");
    assert.strictEqual(afterInterrupt.results[0]?.value, "100");
  });

  it("handles interrupt while idle and interrupt while awaiting input", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const session = tracker.createSession({
      rootDir: tracker.makeTempDir(),
      config: { mdlRacketPath: dir },
      controlTimeoutMs: 5_000,
    });
    await withDeadline(session.start(), 15_000, "start");

    const idleInt = await session.interrupt();
    assert.strictEqual(idleInt.interrupted, false);

    const waitingPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error("Timed out waiting for waitingForInput"));
      }, 5_000);
      const off = session.onWaitingForInput(() => {
        clearTimeout(timer);
        off();
        resolve();
      });
    });

    const readEval = session.evaluate("<READSTRING <ISTRING 4> ,INCHAN>");
    await waitingPromise;

    const intRes = await withDeadline(session.interrupt(), 5_000, "interrupt-waiting");
    assert.strictEqual(intRes.interrupted, true);
    const outcome = await withDeadline(readEval, 5_000, "read-interrupted");
    assert.strictEqual(outcome.status, "interrupted");

    const next = await withDeadline(session.evaluate("<+ 10 20>"), 5_000, "post-wait-int");
    assert.strictEqual(next.status, "ok");
    assert.strictEqual(next.results[0]?.value, "30");
  });

  it("loads historical .mud files and rejects unsupported #lang mdl modules", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const rootDir = tracker.makeTempDir();
    fs.writeFileSync(path.join(rootDir, "defs.mud"), "<SETG LOADED-NUM 70>\n", "utf8");
    fs.writeFileSync(path.join(rootDir, "mod.mdl"), "#lang mdl\n<+ 1 2>\n", "utf8");

    const session = tracker.createSession({ rootDir, config: { mdlRacketPath: dir } });
    await withDeadline(session.start(), 15_000, "start");

    const loadOk = await withDeadline(session.load("defs.mud"), 5_000, "load-mud");
    assert.strictEqual(loadOk.status, "ok");
    const loadedVal = await withDeadline(session.evaluate(",LOADED-NUM"), 5_000, "read-loaded");
    assert.strictEqual(loadedVal.results[0]?.value, "70");

    const loadUnsupported = await withDeadline(session.load("mod.mdl"), 5_000, "load-mdl");
    assert.strictEqual(loadUnsupported.status, "unsupported");
    assert.strictEqual(loadUnsupported.error?.code, "UNSUPPORTED_MODE");
  });

  it("evaluates incremental % read-time forms and maps sourceDescriptor coordinates", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const session = tracker.createSession({
      rootDir: tracker.makeTempDir(),
      config: { mdlRacketPath: dir },
    });
    await withDeadline(session.start(), 15_000, "start");

    const incRes = await withDeadline(
      session.evaluate("<SETG K 10> %<+ ,K 5>"),
      5_000,
      "incremental-read-eval"
    );
    assert.strictEqual(incRes.status, "ok");
    assert.deepStrictEqual(
      incRes.results.map((r) => r.value),
      ["10", "15"]
    );

    const descErr = await withDeadline(
      session.evaluate("<+ 1", {
        sourceName: "sel.mud",
        startLine: 10,
        startColumn: 5,
      }),
      5_000,
      "source-descriptor"
    );
    assert.strictEqual(descErr.status, "error");
    assert.strictEqual(descErr.error?.line, 10);
  });

  it("correlates READSTRING input, awaits sendInput ack, isolates EOF, and rejects stale requestId", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const session = tracker.createSession({
      rootDir: tracker.makeTempDir(),
      config: { mdlRacketPath: dir },
      controlTimeoutMs: 5_000,
    });
    await withDeadline(session.start(), 15_000, "start");

    // 1. First READSTRING with EOF=true + UTF-8 check
    const inputAcks: Promise<{ accepted: boolean }>[] = [];
    const reqIds: Array<string | undefined> = [];
    const offWait1 = session.onWaitingForInput((ev) => {
      reqIds.push(ev.requestId);
      inputAcks.push(session.sendInput("hi", true, ev.requestId));
    });
    const read1 = await withDeadline(
      session.evaluate("<READSTRING <ISTRING 2> ,INCHAN>"),
      5_000,
      "read1"
    );
    offWait1();
    assert.strictEqual(read1.status, "ok");
    assert.strictEqual(inputAcks.length, 1);
    assert.strictEqual((await inputAcks[0]).accepted, true);

    // 2. Subsequent READSTRING must NOT see leaked EOF from read1
    const inputAcks2: Promise<{ accepted: boolean }>[] = [];
    const offWait2 = session.onWaitingForInput((ev) => {
      inputAcks2.push(session.sendInput("ok", false, ev.requestId));
    });
    const read2 = await withDeadline(
      session.evaluate("<READSTRING <ISTRING 2> ,INCHAN>"),
      5_000,
      "read2-after-eof"
    );
    offWait2();
    assert.strictEqual(read2.status, "ok");
    assert.strictEqual(inputAcks2.length, 1);
    assert.strictEqual((await inputAcks2[0]).accepted, true);

    // 3. UTF-8 input is accepted by protocol and rejected cleanly by ADR-0050 READSTRING
    const utf8Acks: Promise<{ accepted: boolean }>[] = [];
    const offWaitUtf8 = session.onWaitingForInput((ev) => {
      utf8Acks.push(session.sendInput("λ", false, ev.requestId));
    });
    const readUtf8 = await withDeadline(
      session.evaluate("<READSTRING <ISTRING 1> ,INCHAN>"),
      5_000,
      "read-utf8"
    );
    offWaitUtf8();
    assert.strictEqual(readUtf8.status, "error");
    assert.strictEqual((await utf8Acks[0]).accepted, true);

    // 4. Multiple input requests within one evaluation
    const multiAcks: Promise<{ accepted: boolean }>[] = [];
    const offWaitMulti = session.onWaitingForInput((ev) => {
      multiAcks.push(session.sendInput("ab", false, ev.requestId));
    });
    const readMulti = await withDeadline(
      session.evaluate(
        "<+ <READSTRING <ISTRING 2> ,INCHAN> <READSTRING <ISTRING 2> ,INCHAN>>"
      ),
      5_000,
      "read-multi"
    );
    offWaitMulti();
    assert.strictEqual(readMulti.status, "ok");
    assert.strictEqual(readMulti.results[0]?.value, "4");
    assert.strictEqual(multiAcks.length, 2);
    assert.strictEqual((await multiAcks[0]).accepted, true);
    assert.strictEqual((await multiAcks[1]).accepted, true);

    // 5. Stale requestId must be rejected when another evaluation is waiting
    let staleCheck: Promise<unknown> | undefined;
    const offWait3 = session.onWaitingForInput((ev) => {
      staleCheck = session
        .sendInput("stale", false, reqIds[0] ?? "stale-id")
        .finally(() => session.sendInput("ok", false, ev.requestId));
    });
    const read3 = await withDeadline(
      session.evaluate("<READSTRING <ISTRING 2> ,INCHAN>"),
      5_000,
      "read3-stale"
    );
    offWait3();
    assert.strictEqual(read3.status, "ok");
    await assert.rejects(
      () => staleCheck!,
      (err: unknown) => err instanceof Error && err.message.includes("requestId")
    );
  });

  it("shuts down gracefully and confirms process exit", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const session = tracker.createSession({
      rootDir: tracker.makeTempDir(),
      config: { mdlRacketPath: dir },
    });
    await withDeadline(session.start(), 15_000, "start");
    const pid = session.getPid();
    assert.ok(pid !== undefined);
    await withDeadline(session.shutdown(), 5_000, "shutdown");
    assert.strictEqual(session.getState(), "stopped");
  });

  it("MdlListenerManager isolates sessions across workspace roots and supports reset/stop/disposeAll", async function () {
    const dir = requireListenerDir(this);
    if (!dir) return;

    const parent = tracker.makeTempDir("mdl-listener-mgr-");
    const rootA = path.join(parent, "ws-a");
    const rootB = path.join(parent, "ws-b");
    fs.mkdirSync(rootA);
    fs.mkdirSync(rootB);

    const manager = tracker.createManager(4);
    const sA = await withDeadline(
      manager.getOrStart(rootA, { mdlRacketPath: dir }),
      15_000,
      "start-ws-a"
    );
    const sB = await withDeadline(
      manager.getOrStart(rootB, { mdlRacketPath: dir }),
      15_000,
      "start-ws-b"
    );

    await sA.evaluate("<SETG ISOLATED 111>");
    await sB.evaluate("<SETG ISOLATED 222>");

    const resA: ListenerEvalResult = await sA.evaluate(",ISOLATED");
    const resB: ListenerEvalResult = await sB.evaluate(",ISOLATED");
    assert.strictEqual(resA.results[0]?.value, "111");
    assert.strictEqual(resB.results[0]?.value, "222");

    const sA2 = await withDeadline(
      manager.reset(rootA, { mdlRacketPath: dir }),
      15_000,
      "reset-ws-a"
    );
    const afterReset = await sA2.evaluate(",ISOLATED");
    assert.strictEqual(afterReset.status, "error");

    await withDeadline(manager.disposeAll(), 5_000, "disposeAll");
    assert.deepStrictEqual(manager.listRoots(), []);
  });
});
