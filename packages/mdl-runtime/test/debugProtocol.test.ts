import * as assert from "node:assert/strict";
import {
  DEBUG_PROTOCOL_VERSION,
  encodeFrame,
  FrameParser,
  MdlDebugClient,
  MdlDebugError,
  ProcessAdapter,
  SpawnedProcessHandle,
  SpawnOptions,
} from "../src/index";

interface ScriptedProcess {
  handle: FakeHandle;
  onRequest: (req: Record<string, unknown>, handle: FakeHandle) => void;
}

class FakeHandle implements SpawnedProcessHandle {
  public readonly pid = 42424;
  private stdoutListeners: Array<(chunk: Buffer) => void> = [];
  private stderrListeners: Array<(chunk: Buffer) => void> = [];
  private exitListeners: Array<
    (code: number | null, signal: NodeJS.Signals | null) => void
  > = [];
  private errorListeners: Array<(err: Error) => void> = [];
  private readonly parser: FrameParser;
  public readonly receivedRequests: Array<Record<string, unknown>> = [];
  public readonly signals: Array<NodeJS.Signals | undefined> = [];

  constructor(
    private readonly onReq: (req: Record<string, unknown>, handle: FakeHandle) => void
  ) {
    this.parser = new FrameParser(
      (frame) => {
        this.receivedRequests.push(frame);
        this.onReq(frame, this);
      },
      () => undefined
    );
  }

  public onStdout(listener: (chunk: Buffer) => void): void {
    this.stdoutListeners.push(listener);
  }

  public onStderr(listener: (chunk: Buffer) => void): void {
    this.stderrListeners.push(listener);
  }

  public onExit(
    listener: (code: number | null, signal: NodeJS.Signals | null) => void
  ): void {
    this.exitListeners.push(listener);
  }

  public onError(listener: (err: Error) => void): void {
    this.errorListeners.push(listener);
  }

  public writeStdin(data: string): void {
    this.parser.feed(Buffer.from(data, "utf8"));
  }

  public emitRawStdout(buf: Buffer): void {
    for (const l of this.stdoutListeners) l(buf);
  }

  public endStdin(): void {}

  public kill(signal?: NodeJS.Signals): boolean {
    this.signals.push(signal);
    return true;
  }

  public emitFrame(payload: Record<string, unknown>): void {
    const buf = encodeFrame(payload, 4 * 1024 * 1024);
    for (const l of this.stdoutListeners) {
      l(buf);
    }
  }

  public emitStderr(text: string): void {
    const buf = Buffer.from(text, "utf8");
    for (const l of this.stderrListeners) {
      l(buf);
    }
  }

  public emitExit(code: number | null, signal: NodeJS.Signals | null = null): void {
    for (const l of this.exitListeners) {
      l(code, signal);
    }
  }

  public emitError(err: Error): void {
    for (const l of this.errorListeners) {
      l(err);
    }
  }
}

function makeFakeAdapter(
  onReq: (req: Record<string, unknown>, handle: FakeHandle) => void
): {
  adapter: ProcessAdapter;
  killedPids: Array<{ pid: number; signal: NodeJS.Signals | undefined }>;
  lastHandle: () => FakeHandle | undefined;
} {
  let latest: FakeHandle | undefined;
  const killedPids: Array<{ pid: number; signal: NodeJS.Signals | undefined }> = [];
  const adapter: ProcessAdapter = {
    spawn(_cmd: string, _args: string[], _opts: SpawnOptions): SpawnedProcessHandle {
      latest = new FakeHandle(onReq);
      return latest;
    },
    async killProcessTree(pid: number, signal?: NodeJS.Signals): Promise<void> {
      killedPids.push({ pid, signal });
      latest?.emitExit(null, signal ?? "SIGTERM");
    },
  };
  return {
    adapter,
    killedPids,
    lastHandle: () => latest,
  };
}

function validInitReply(id: unknown): Record<string, unknown> {
  return {
    id,
    ok: true,
    result: {
      protocolVersion: DEBUG_PROTOCOL_VERSION,
      capabilities: {
        debugSupported: true,
        debugProtocolVersions: [DEBUG_PROTOCOL_VERSION],
      },
    },
  };
}

describe("@mdl-tools/runtime MdlDebugClient (offline)", function () {
  this.timeout(10_000);

  const activeClients: MdlDebugClient[] = [];

  afterEach(async () => {
    while (activeClients.length > 0) {
      const c = activeClients.pop()!;
      await c.terminate().catch(() => undefined);
    }
  });

  it("D7: rejects missing debugSupported, wrong version list, and wrong reply version with INCOMPATIBLE_RUNTIME", async () => {
    const cases: Array<{ name: string; reply: (id: unknown) => Record<string, unknown> }> = [
      {
        name: "missing debugSupported",
        reply: (id) => ({
          id,
          ok: true,
          result: {
            protocolVersion: DEBUG_PROTOCOL_VERSION,
            capabilities: { debugProtocolVersions: [DEBUG_PROTOCOL_VERSION] },
          },
        }),
      },
      {
        name: "wrong debugProtocolVersions",
        reply: (id) => ({
          id,
          ok: true,
          result: {
            protocolVersion: DEBUG_PROTOCOL_VERSION,
            capabilities: { debugSupported: true, debugProtocolVersions: ["9.9"] },
          },
        }),
      },
      {
        name: "wrong reply protocolVersion",
        reply: (id) => ({
          id,
          ok: true,
          result: {
            protocolVersion: "9.9",
            capabilities: {
              debugSupported: true,
              debugProtocolVersions: [DEBUG_PROTOCOL_VERSION],
            },
          },
        }),
      },
    ];

    for (const c of cases) {
      const { adapter, killedPids } = makeFakeAdapter((req, h) => {
        if (req.op === "initialize") {
          queueMicrotask(() => h.emitFrame(c.reply(req.id)));
        }
      });
      const client = new MdlDebugClient(
        { rootDir: process.cwd(), config: { racketPath: process.execPath } },
        adapter
      );
      await assert.rejects(
        () => client.start(),
        (err: unknown) =>
          err instanceof MdlDebugError && err.code === "INCOMPATIBLE_RUNTIME",
        `Expected INCOMPATIBLE_RUNTIME for ${c.name}`
      );
      assert.ok(killedPids.length >= 1, `Expected killProcessTree for ${c.name}`);
    }
  });

  it("D5: drops malformed events and response items with stderr output and isolates throwing listeners", async () => {
    const { adapter, lastHandle } = makeFakeAdapter((req, h) => {
      if (req.op === "initialize") {
        queueMicrotask(() => h.emitFrame(validInitReply(req.id)));
      } else if (req.op === "setBreakpoints") {
        queueMicrotask(() =>
          h.emitFrame({
            id: req.id,
            ok: true,
            result: {
              breakpoints: [
                { bad: true },
                { source: "/a.mdl", line: 2, verified: true, status: "verified" },
              ],
            },
          })
        );
      } else if (req.op === "stackTrace") {
        queueMicrotask(() =>
          h.emitFrame({
            id: req.id,
            ok: true,
            result: {
              frames: [
                { id: "not-a-number" },
                { id: 1, name: "F", kind: "mdl", attribution: "original" },
              ],
              totalFrames: 1,
            },
          })
        );
      } else if (req.op === "variables") {
        queueMicrotask(() =>
          h.emitFrame({
            id: req.id,
            ok: true,
            result: {
              variables: [
                { name: 123 },
                { name: "X", value: "1", type: "FIX", variablesReference: 0 },
              ],
              totalVariables: 1,
            },
          })
        );
      } else if (req.op === "terminate") {
        queueMicrotask(() => {
          h.emitFrame({ id: req.id, ok: true, result: {} });
          h.emitExit(0);
        });
      }
    });

    const client = new MdlDebugClient(
      { rootDir: process.cwd(), config: { racketPath: process.execPath } },
      adapter
    );
    activeClients.push(client);
    const events: Array<{ event: string; stream?: string; text?: string }> = [];
    client.onEvent(() => {
      throw new Error("boom in listener");
    });
    client.onEvent((ev) => {
      if (ev.event === "output") {
        events.push({ event: ev.event, stream: ev.stream, text: ev.text });
      } else {
        events.push({ event: ev.event });
      }
    });

    await client.start();
    lastHandle()?.emitFrame({ event: "breakpoint" });
    lastHandle()?.emitFrame({ event: "stopped" });
    const bps = await client.setBreakpoints("/a.mdl", [2]);
    assert.equal(bps.length, 1);
    assert.equal(bps[0].line, 2);

    const stack = await client.stackTrace();
    assert.equal(stack.frames.length, 1);
    assert.equal(stack.frames[0].name, "F");

    const vars = await client.variables(1);
    assert.equal(vars.variables.length, 1);
    assert.equal(vars.variables[0].name, "X");

    await client.terminate();
    assert.ok(
      events.some(
        (e) =>
          e.event === "output" &&
          e.stream === "stderr" &&
          (e.text ?? "").includes("malformed")
      )
    );
  });

  it("D8: times out an unanswered RPC using rpcTimeoutMs", async () => {
    const { adapter } = makeFakeAdapter((req, h) => {
      if (req.op === "initialize") {
        queueMicrotask(() => h.emitFrame(validInitReply(req.id)));
      }
      // Deliberately do not answer stackTrace or terminate
    });
    const client = new MdlDebugClient(
      {
        rootDir: process.cwd(),
        config: { racketPath: process.execPath },
        rpcTimeoutMs: 50,
      },
      adapter
    );
    await client.start();
    await assert.rejects(
      () => client.stackTrace(),
      (err: unknown) => err instanceof MdlDebugError && err.code === "TIMEOUT"
    );
    await client.terminate();
  });

  it("D9: calls killProcessTree when terminate does not exit naturally and handles clean exit & spawn error", async () => {
    // 1. Clean exit: no killProcessTree needed
    {
      const { adapter, killedPids } = makeFakeAdapter((req, h) => {
        if (req.op === "initialize") {
          queueMicrotask(() => h.emitFrame(validInitReply(req.id)));
        } else if (req.op === "terminate") {
          queueMicrotask(() => {
            h.emitFrame({ id: req.id, ok: true, result: {} });
            h.emitFrame({ event: "exited", exitCode: 0 });
            h.emitFrame({ event: "terminated" });
            h.emitExit(0);
          });
        }
      });
      const client = new MdlDebugClient(
        { rootDir: process.cwd(), config: { racketPath: process.execPath } },
        adapter
      );
      let exitCode: number | null = null;
      client.onExit((info) => {
        exitCode = info.code;
      });
      await client.start();
      await client.terminate();
      assert.equal(exitCode, 0);
      assert.equal(killedPids.length, 0);
    }

    // 2. Hung process: forceKill calls killProcessTree
    {
      const { adapter, killedPids } = makeFakeAdapter((req, h) => {
        if (req.op === "initialize") {
          queueMicrotask(() => h.emitFrame(validInitReply(req.id)));
        }
      });
      const client = new MdlDebugClient(
        {
          rootDir: process.cwd(),
          config: { racketPath: process.execPath },
          rpcTimeoutMs: 40,
        },
        adapter
      );
      await client.start();
      await client.terminate();
      assert.ok(killedPids.length >= 1);
    }

    // 3. Spawn error marks exited immediately without waiting for kill timeout
    {
      const { adapter, killedPids } = makeFakeAdapter((_req, h) => {
        queueMicrotask(() => h.emitError(new Error("ENOENT")));
      });
      const client = new MdlDebugClient(
        { rootDir: process.cwd(), config: { racketPath: process.execPath } },
        adapter
      );
      const t0 = Date.now();
      await assert.rejects(() => client.start(), /ENOENT/);
      assert.ok(Date.now() - t0 < 1000);
      assert.equal(killedPids.length, 0);
    }
  });

  it("D10: maps collection-not-found startup exit to an actionable INCOMPATIBLE_RUNTIME error", async () => {
    const { adapter } = makeFakeAdapter((req, h) => {
      if (req.op === "initialize") {
        queueMicrotask(() => {
          h.emitStderr(
            "standard-module-name-resolver: collection not found\n  for module path: mdl/debug-protocol\n"
          );
          h.emitExit(1);
        });
      }
    });
    const client = new MdlDebugClient(
      { rootDir: process.cwd(), config: { racketPath: process.execPath } },
      adapter
    );
    activeClients.push(client);
    await assert.rejects(
      () => client.start(),
      (err: unknown) =>
        err instanceof MdlDebugError &&
        err.code === "INCOMPATIBLE_RUNTIME" &&
        err.message.includes("mdl/debug-protocol") &&
        err.message.includes("mdl.runtime.mdlRacketPath")
    );
  });

  it("B1: invalidates session, rejects pending/future RPCs, emits terminated, and kills process on framing error", async () => {
    const { adapter, killedPids, lastHandle } = makeFakeAdapter((req, h) => {
      if (req.op === "initialize") {
        queueMicrotask(() => h.emitFrame(validInitReply(req.id)));
      }
      // stackTrace left pending
    });
    const client = new MdlDebugClient(
      { rootDir: process.cwd(), config: { racketPath: process.execPath } },
      adapter
    );
    activeClients.push(client);
    const events: string[] = [];
    const stderrs: string[] = [];
    client.onEvent((ev) => {
      events.push(ev.event);
      if (ev.event === "output" && ev.stream === "stderr") {
        stderrs.push(ev.text);
      }
    });

    await client.start();
    const pendingStack = client.stackTrace();
    lastHandle()?.emitRawStdout(Buffer.from("Content-Length: 5\r\n\r\n{bad!", "utf8"));
    // Second frame after corruption must be ignored (no resync)
    lastHandle()?.emitRawStdout(encodeFrame({ event: "continued" }));

    await assert.rejects(
      () => pendingStack,
      (err: unknown) => err instanceof MdlDebugError && err.code === "INVALID_FRAME"
    );
    await assert.rejects(
      () => client.stackTrace(),
      (err: unknown) => err instanceof MdlDebugError && err.code === "INVALID_FRAME"
    );
    assert.ok(events.includes("terminated"));
    assert.ok(!events.includes("continued"));
    assert.ok(stderrs.some((s) => s.includes("Fatal framing error")));
    assert.ok(killedPids.length >= 1);
  });
});
