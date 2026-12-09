import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  encodeFrame,
  FrameParseError,
  FrameParser,
  LISTENER_PROTOCOL_VERSION,
  MAX_FRAME_BYTES,
  MAX_REQUEST_BYTES,
  MdlListenerError,
  MdlListenerSession,
  ProcessAdapter,
  RequestTooLargeError,
  SpawnedProcessHandle,
  SpawnOptions,
} from "../src/index";

class FakeListenerHandle implements SpawnedProcessHandle {
  public readonly pid = 51515;
  private stdoutListeners: Array<(chunk: Buffer) => void> = [];
  private stderrListeners: Array<(chunk: Buffer) => void> = [];
  private exitListeners: Array<
    (code: number | null, signal: NodeJS.Signals | null) => void
  > = [];
  private errorListeners: Array<(err: Error) => void> = [];
  private readonly parser: FrameParser;
  public readonly requests: Array<Record<string, unknown>> = [];

  constructor(
    private readonly onReq: (req: Record<string, unknown>, handle: FakeListenerHandle) => void
  ) {
    this.parser = new FrameParser(
      (frame) => {
        this.requests.push(frame);
        this.onReq(frame, this);
      },
      () => undefined
    );
  }

  onStdout(listener: (chunk: Buffer) => void): void {
    this.stdoutListeners.push(listener);
  }

  onStderr(listener: (chunk: Buffer) => void): void {
    this.stderrListeners.push(listener);
  }

  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void {
    this.exitListeners.push(listener);
  }

  onError(listener: (err: Error) => void): void {
    this.errorListeners.push(listener);
  }

  writeStdin(data: string): void {
    this.parser.feed(Buffer.from(data, "utf8"));
  }

  endStdin(): void {}

  kill(): boolean {
    return true;
  }

  emitFrame(payload: Record<string, unknown>): void {
    const buf = encodeFrame(payload, MAX_FRAME_BYTES);
    for (const l of this.stdoutListeners) {
      l(buf);
    }
  }

  emitExit(code: number | null, signal: NodeJS.Signals | null = null): void {
    for (const l of this.exitListeners) {
      l(code, signal);
    }
  }
}

function makeFakeAdapter(
  onReq: (req: Record<string, unknown>, handle: FakeListenerHandle) => void
): {
  adapter: ProcessAdapter;
  killedPids: number[];
  lastHandle: () => FakeListenerHandle | undefined;
} {
  let latest: FakeListenerHandle | undefined;
  const killedPids: number[] = [];
  const adapter: ProcessAdapter = {
    spawn(_cmd: string, _args: string[], _opts: SpawnOptions): SpawnedProcessHandle {
      latest = new FakeListenerHandle(onReq);
      return latest;
    },
    async killProcessTree(pid: number, signal?: NodeJS.Signals): Promise<void> {
      killedPids.push(pid);
      latest?.emitExit(null, signal ?? "SIGKILL");
    },
  };
  return { adapter, killedPids, lastHandle: () => latest };
}

function sendInitOk(req: Record<string, unknown>, h: FakeListenerHandle): void {
  h.emitFrame({
    id: req.id,
    ok: true,
    result: {
      protocolVersion: LISTENER_PROTOCOL_VERSION,
      capabilities: {
        protocolVersions: [LISTENER_PROTOCOL_VERSION],
        persistentSession: true,
        supportedLoadModes: ["fload"],
        structuredResults: true,
        structuredDiagnostics: true,
        interruptSupported: true,
        programInputSupported: true,
        requestCorrelatedInput: true,
      },
    },
  });
  h.emitFrame({ event: "state", state: "ready" });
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
    // Fail-closed: subsequent feeds without reset() are ignored
    parser.feed(Buffer.from("Content-Length: 10\r\n\r\n{\"a\":1234}", "utf8"));
    assert.strictEqual(errors.length, 1);

    parser.reset();
    parser.feed(Buffer.from("Bad-Header: nope\r\n\r\n", "utf8"));
    parser.reset();
    parser.feed(Buffer.from("Content-Length: 4\r\n\r\n{bad", "utf8"));

    assert.strictEqual(errors.length, 3);
    assert.strictEqual(errors[0].code, "FRAME_TOO_LARGE");
    assert.strictEqual(errors[1].code, "INVALID_FRAME");
    assert.strictEqual(errors[2].code, "INVALID_FRAME");
  });
});

describe("@mdl-tools/runtime listener control timeouts & teardown (offline)", function () {
  this.timeout(10_000);

  const tracked: MdlListenerSession[] = [];
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-listener-offline-"));
    tempDirs.push(d);
    return d;
  }

  afterEach(async () => {
    while (tracked.length > 0) {
      const s = tracked.pop()!;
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

  it("rejects initialization with START_TIMEOUT when runtime never replies", async () => {
    const { adapter, killedPids } = makeFakeAdapter(() => undefined);
    const session = new MdlListenerSession(
      {
        rootDir: makeTempDir(),
        config: { racketPath: process.execPath },
        startTimeoutMs: 40,
      },
      adapter
    );
    tracked.push(session);

    await assert.rejects(
      () => session.start(),
      (err: unknown) => err instanceof MdlListenerError && err.code === "START_TIMEOUT"
    );
    assert.ok(killedPids.length >= 1);
  });

  it("times out unanswered interrupt with CONTROL_TIMEOUT and terminates session", async () => {
    const { adapter, killedPids } = makeFakeAdapter((req, h) => {
      if (req.op === "initialize") {
        queueMicrotask(() => sendInitOk(req, h));
      } else if (req.op === "evaluate") {
        queueMicrotask(() => h.emitFrame({ event: "state", state: "evaluating" }));
      }
      // Deliberately never answer interrupt
    });
    const session = new MdlListenerSession(
      {
        rootDir: makeTempDir(),
        config: { racketPath: process.execPath },
        controlTimeoutMs: 40,
      },
      adapter
    );
    tracked.push(session);

    await session.start();
    const evalPromise = session.evaluate("<REPEAT () <+ 1 1>>");
    await new Promise<void>((resolve) => {
      const off = session.onStateChange((st) => {
        if (st === "evaluating") {
          off();
          resolve();
        }
      });
    });

    await assert.rejects(
      () => session.interrupt(),
      (err: unknown) => err instanceof MdlListenerError && err.code === "CONTROL_TIMEOUT"
    );
    await assert.rejects(() => evalPromise);
    assert.strictEqual(session.getState(), "failed");
    assert.ok(killedPids.length >= 1);
  });

  it("times out unanswered sendInput with CONTROL_TIMEOUT and terminates session", async () => {
    const { adapter, killedPids } = makeFakeAdapter((req, h) => {
      if (req.op === "initialize") {
        queueMicrotask(() => sendInitOk(req, h));
      } else if (req.op === "evaluate") {
        queueMicrotask(() => {
          h.emitFrame({ event: "state", state: "evaluating" });
          h.emitFrame({ event: "waitingForInput", requestId: req.id });
        });
      }
      // Deliberately never answer inputResponse
    });
    const session = new MdlListenerSession(
      {
        rootDir: makeTempDir(),
        config: { racketPath: process.execPath },
        controlTimeoutMs: 40,
      },
      adapter
    );
    tracked.push(session);

    await session.start();
    const evalPromise = session.evaluate("<READSTRING <ISTRING 2> ,INCHAN>");
    await new Promise<void>((resolve) => {
      const off = session.onWaitingForInput(() => {
        off();
        resolve();
      });
    });

    await assert.rejects(
      () => session.sendInput("hi", false),
      (err: unknown) => err instanceof MdlListenerError && err.code === "CONTROL_TIMEOUT"
    );
    await assert.rejects(() => evalPromise);
    assert.ok(killedPids.length >= 1);
  });

  it("escalates shutdown timeout to killProcessTree", async () => {
    const { adapter, killedPids } = makeFakeAdapter((req, h) => {
      if (req.op === "initialize") {
        queueMicrotask(() => sendInitOk(req, h));
      }
      // Deliberately never answer shutdown
    });
    const session = new MdlListenerSession(
      {
        rootDir: makeTempDir(),
        config: { racketPath: process.execPath },
        shutdownTimeoutMs: 40,
      },
      adapter
    );
    tracked.push(session);

    await session.start();
    await session.shutdown();
    assert.strictEqual(session.getState(), "stopped");
    assert.ok(killedPids.length >= 1);
  });

  it("teardown terminates session even when an evaluation promise is abandoned", async () => {
    const { adapter, killedPids } = makeFakeAdapter((req, h) => {
      if (req.op === "initialize") {
        queueMicrotask(() => sendInitOk(req, h));
      }
    });
    const session = new MdlListenerSession(
      {
        rootDir: makeTempDir(),
        config: { racketPath: process.execPath },
        shutdownTimeoutMs: 40,
      },
      adapter
    );
    await session.start();
    const dangling = session.evaluate("<REPEAT () <+ 1 1>>");
    await session.shutdown();
    await assert.rejects(() => dangling);
    assert.ok(killedPids.length >= 1);
  });
});
