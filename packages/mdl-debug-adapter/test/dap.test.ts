import * as assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  DebugBreakpointInfo,
  DebugCapabilities,
  DebugLaunchParams,
  DebugProtocolEvent,
  DebugScopeInfo,
  DebugStackFrameInfo,
  DebugVariableInfo,
  encodeFrame,
  FrameParser,
  MdlDebugClient,
} from "@mdl-tools/runtime";
import { DapEvent, DapResponse, DapSession } from "../src/dap";

const MDL_RACKET_WORKTREE =
  process.env.MDL_RACKET_DIR ||
  path.resolve(__dirname, "../../../../.cache/corpora/mdl_racket_debugger");

function hasM6bRacket(): boolean {
  const exists = fs.existsSync(
    path.join(MDL_RACKET_WORKTREE, "mdl/debug-protocol.rkt")
  );
  if (!exists && process.env.MDL_REQUIRE_DEBUGGER === "1") {
    throw new Error(
      `MDL_REQUIRE_DEBUGGER=1 but mdl/debug-protocol.rkt not found at ${MDL_RACKET_WORKTREE}`
    );
  }
  return exists;
}

class TestDapHarness {
  public readonly messages: Array<DapResponse | DapEvent> = [];
  private seq = 1;
  private readonly waiters: Array<() => void> = [];
  public readonly session: DapSession;

  constructor() {
    this.session = new DapSession((msg) => {
      this.messages.push(msg);
      const copy = this.waiters.splice(0, this.waiters.length);
      for (const w of copy) w();
    });
  }

  public async request(
    command: string,
    args?: Record<string, unknown>
  ): Promise<DapResponse> {
    const reqSeq = this.seq++;
    await this.session.handleRequest({
      seq: reqSeq,
      type: "request",
      command,
      arguments: args,
    });
    const resp = this.messages.find(
      (m): m is DapResponse =>
        m.type === "response" && m.request_seq === reqSeq
    );
    assert.ok(resp, `Missing DAP response for ${command}`);
    return resp;
  }

  public async waitForEvent(
    eventName: string,
    afterIndex = 0,
    timeoutMs = 10_000
  ): Promise<{ event: DapEvent; index: number }> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      for (let i = afterIndex; i < this.messages.length; i++) {
        const msg = this.messages[i];
        if (msg.type === "event" && msg.event === eventName) {
          return { event: msg, index: i };
        }
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out waiting for DAP event '${eventName}'`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => resolve(), Math.min(remaining, 100));
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

describe("@mdl-tools/debug-adapter DAP Session", function () {
  this.timeout(45_000);

  const activeHarnesses: TestDapHarness[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (activeHarnesses.length > 0) {
      await activeHarnesses.pop()!.session.dispose().catch(() => undefined);
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("handles initialize and rejects launch without program", async () => {
    const h = new TestDapHarness();
    const init = await h.request("initialize");
    assert.equal(init.success, true);
    assert.equal(init.body?.supportsConfigurationDoneRequest, true);
    assert.equal(init.body?.supportsTerminateRequest, true);

    const launch = await h.request("launch", {});
    assert.equal(launch.success, false);
    assert.match(launch.message ?? "", /program|entryFile/);

    const unknown = await h.request("bogusCommand", {});
    assert.equal(unknown.success, false);
  });

  it("debugs #lang mdl program with breakpoints, stackTrace, scopes, variables, stepIn, and continue", async function () {
    if (!hasM6bRacket()) {
      this.skip();
      return;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-dap-lang-"));
    try {
      const prog = path.join(tmp, "rec.mdl");
      fs.writeFileSync(
        prog,
        [
          "#lang mdl",
          "<SETG G-VAL '(10 20)>",
          "<DEFINE SUM (N)",
          "  <COND (<L=? .N 0> 0)",
          "        (T <+ .N <SUM <- .N 1>>>)>>",
          "<PRIN1 <SUM 2>>",
          "<CRLF>",
          "",
        ].join("\n"),
        "utf8"
      );

      const h = new TestDapHarness();
      activeHarnesses.push(h);
      assert.equal((await h.request("initialize")).success, true);
      assert.equal(
        (
          await h.request("launch", {
            program: prog,
            rootDir: tmp,
            mdlRacketPath: MDL_RACKET_WORKTREE,
          })
        ).success,
        true
      );

      const bpRes = await h.request("setBreakpoints", {
        source: { path: prog },
        breakpoints: [{ line: 4 }],
      });
      assert.equal(bpRes.success, true);

      assert.equal((await h.request("configurationDone")).success, true);
      const stop1 = await h.waitForEvent("stopped");
      assert.equal(stop1.event.body?.reason, "breakpoint");

      const threadsRes = await h.request("threads");
      assert.equal((threadsRes.body?.threads as unknown[]).length, 1);

      const stackRes = await h.request("stackTrace", { threadId: 1 });
      const frames = stackRes.body?.stackFrames as Array<{
        id: number;
        name: string;
      }>;
      assert.ok(frames.length >= 2);

      const scopesRes = await h.request("scopes", { frameId: frames[0].id });
      const scopes = scopesRes.body?.scopes as Array<{
        name: string;
        variablesReference: number;
      }>;
      assert.deepEqual(
        scopes.map((s) => s.name),
        ["Locals", "Globals", "OBLISTs"]
      );

      const localsRes = await h.request("variables", {
        variablesReference: scopes[0].variablesReference,
      });
      const localVars = localsRes.body?.variables as Array<{ name: string }>;
      assert.ok(localVars.some((v) => v.name === "N"));

      // D12: Globals scope must include G-VAL across paged/sorted variables
      const globalsRes = await h.request("variables", {
        variablesReference: scopes[1].variablesReference,
      });
      const globalVars = globalsRes.body?.variables as Array<{ name: string }>;
      assert.ok(
        globalVars.some((v) => v.name === "G-VAL"),
        "Expected Globals scope to contain G-VAL"
      );

      const afterStop1 = stop1.index + 1;
      assert.equal((await h.request("stepIn", { threadId: 1 })).success, true);
      const stop2 = await h.waitForEvent("stopped", afterStop1);
      assert.equal(stop2.event.body?.reason, "step");

      assert.equal(
        (
          await h.request("setBreakpoints", {
            source: { path: prog },
            breakpoints: [],
          })
        ).success,
        true
      );
      const afterStop2 = stop2.index + 1;
      assert.equal((await h.request("continue", { threadId: 1 })).success, true);
      const exited = await h.waitForEvent("exited", afterStop2);
      assert.equal(exited.event.body?.exitCode, 0);

      assert.equal((await h.request("terminate")).success, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("debugs historical FLOAD program with pending breakpoints and exception stop", async function () {
    if (!hasM6bRacket()) {
      this.skip();
      return;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-dap-fload-"));
    try {
      const lib = path.join(tmp, "lib.mud");
      const main = path.join(tmp, "main.mud");
      fs.writeFileSync(lib, "<DEFINE BOOM (X)\n  </ .X 0>>\n", "utf8");
      fs.writeFileSync(main, '<FLOAD "lib.mud">\n<BOOM 5>\n', "utf8");

      const h = new TestDapHarness();
      activeHarnesses.push(h);
      assert.equal((await h.request("initialize")).success, true);
      assert.equal(
        (
          await h.request("launch", {
            program: main,
            rootDir: tmp,
            mode: "fload-loader",
            mdlRacketPath: MDL_RACKET_WORKTREE,
          })
        ).success,
        true
      );

      const bpRes = await h.request("setBreakpoints", {
        source: { path: lib },
        breakpoints: [{ line: 2 }],
      });
      const bps = bpRes.body?.breakpoints as Array<{ verified: boolean }>;
      assert.equal(bps[0].verified, false);

      assert.equal((await h.request("configurationDone")).success, true);
      const stopBp = await h.waitForEvent("stopped");
      assert.equal(stopBp.event.body?.reason, "breakpoint");

      const afterBp = stopBp.index + 1;
      assert.equal((await h.request("continue", { threadId: 1 })).success, true);
      const stopExc = await h.waitForEvent("stopped", afterBp);
      assert.equal(stopExc.event.body?.reason, "exception");

      const afterExc = stopExc.index + 1;
      assert.equal((await h.request("continue", { threadId: 1 })).success, true);
      const exited = await h.waitForEvent("exited", afterExc);
      assert.equal(exited.event.body?.exitCode, 1);

      assert.equal((await h.request("terminate")).success, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("D15: round-trips symlinked client source paths in breakpoints and stackFrames", async function () {
    if (!hasM6bRacket()) {
      this.skip();
      return;
    }
    const realDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-dap-sym-real-"));
    const linkDir = path.join(os.tmpdir(), `mdl-dap-sym-link-${Date.now()}`);
    fs.symlinkSync(realDir, linkDir);
    try {
      const progInLink = path.join(linkDir, "sym.mdl");
      fs.writeFileSync(
        path.join(realDir, "sym.mdl"),
        "#lang mdl\n<DEFINE F (X) <+ .X 1>>\n<PRIN1 <F 2>>\n<CRLF>\n",
        "utf8"
      );
      const h = new TestDapHarness();
      activeHarnesses.push(h);
      assert.equal((await h.request("initialize")).success, true);
      assert.equal(
        (
          await h.request("launch", {
            program: progInLink,
            rootDir: linkDir,
            mdlRacketPath: MDL_RACKET_WORKTREE,
          })
        ).success,
        true
      );
      const bpRes = await h.request("setBreakpoints", {
        source: { path: progInLink },
        breakpoints: [{ line: 2 }],
      });
      const bps = bpRes.body?.breakpoints as Array<{ source?: { path?: string } }>;
      assert.equal(bps[0].source?.path, progInLink);

      assert.equal((await h.request("configurationDone")).success, true);
      await h.waitForEvent("stopped");
      const stackRes = await h.request("stackTrace", { threadId: 1 });
      const frames = stackRes.body?.stackFrames as Array<{
        source?: { path?: string };
      }>;
      assert.ok(frames.length >= 1);
      assert.equal(frames[0].source?.path, progInLink);
      assert.equal((await h.request("terminate")).success, true);
    } finally {
      fs.rmSync(linkDir, { recursive: true, force: true });
      fs.rmSync(realDir, { recursive: true, force: true });
    }
  });
});

interface FakeClientBehavior {
  onLaunch?: (params: DebugLaunchParams) => void;
  setBreakpoints?: (source: string, lines: number[]) => DebugBreakpointInfo[];
  stackTrace?: (
    startFrame: number,
    levels: number
  ) => Promise<{ frames: DebugStackFrameInfo[]; totalFrames: number }>;
  scopes?: (frameId: number) => DebugScopeInfo[];
  variables?: (
    ref: number,
    start: number,
    count: number
  ) => { variables: DebugVariableInfo[]; totalVariables: number };
}

class FakeDebugClient {
  private readonly eventListeners = new Set<(ev: DebugProtocolEvent) => void>();
  private readonly exitListeners = new Set<
    (info: { code: number | null; signal: NodeJS.Signals | null }) => void
  >();
  public launchedParams: DebugLaunchParams | undefined;
  public terminated = false;

  constructor(private readonly behavior: FakeClientBehavior = {}) {}

  public onEvent(listener: (ev: DebugProtocolEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  public onExit(
    listener: (info: { code: number | null; signal: NodeJS.Signals | null }) => void
  ): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  public emit(ev: DebugProtocolEvent): void {
    for (const l of this.eventListeners) l(ev);
  }

  public emitExit(code: number | null, signal: NodeJS.Signals | null = null): void {
    for (const l of this.exitListeners) l({ code, signal });
  }

  public async start(): Promise<DebugCapabilities> {
    return { debugSupported: true, debugProtocolVersions: ["1.0"] };
  }

  public async launch(params: DebugLaunchParams): Promise<void> {
    this.launchedParams = params;
    this.behavior.onLaunch?.(params);
  }

  public async setBreakpoints(
    source: string,
    lines: number[]
  ): Promise<DebugBreakpointInfo[]> {
    if (this.behavior.setBreakpoints) {
      return this.behavior.setBreakpoints(source, lines);
    }
    return lines.map((line) => ({
      source,
      line,
      requestedLine: line,
      verified: true,
      status: "verified" as const,
    }));
  }

  public async configurationDone(): Promise<void> {}
  public async continueExecution(): Promise<boolean> {
    return true;
  }
  public async stepIn(): Promise<boolean> {
    return true;
  }
  public async stepOver(): Promise<boolean> {
    return true;
  }
  public async stepOut(): Promise<boolean> {
    return true;
  }
  public async pause(): Promise<void> {}

  public async stackTrace(
    startFrame = 0,
    levels = 50
  ): Promise<{ frames: DebugStackFrameInfo[]; totalFrames: number }> {
    if (this.behavior.stackTrace) {
      return this.behavior.stackTrace(startFrame, levels);
    }
    return { frames: [], totalFrames: 0 };
  }

  public async scopes(frameId: number): Promise<DebugScopeInfo[]> {
    return this.behavior.scopes ? this.behavior.scopes(frameId) : [];
  }

  public async variables(
    variablesReference: number,
    start = 0,
    count = 100
  ): Promise<{ variables: DebugVariableInfo[]; totalVariables: number }> {
    if (this.behavior.variables) {
      return this.behavior.variables(variablesReference, start, count);
    }
    return { variables: [], totalVariables: 0 };
  }

  public async terminate(): Promise<void> {
    this.terminated = true;
  }
}

function createFakeHarness(behavior: FakeClientBehavior = {}): {
  messages: Array<DapResponse | DapEvent>;
  fake: FakeDebugClient;
  session: DapSession;
  request: (cmd: string, args?: Record<string, unknown>) => Promise<DapResponse>;
} {
  const messages: Array<DapResponse | DapEvent> = [];
  const fake = new FakeDebugClient(behavior);
  const session = new DapSession(
    (msg) => messages.push(msg),
    () => fake as unknown as MdlDebugClient
  );
  let seq = 1;
  return {
    messages,
    fake,
    session,
    async request(command: string, args?: Record<string, unknown>): Promise<DapResponse> {
      const reqSeq = seq++;
      await session.handleRequest({
        seq: reqSeq,
        type: "request",
        command,
        arguments: args,
      });
      const resp = messages.find(
        (m): m is DapResponse => m.type === "response" && m.request_seq === reqSeq
      );
      assert.ok(resp, `Missing DAP response for ${command}`);
      return resp;
    },
  };
}

describe("@mdl-tools/debug-adapter DAP Session (offline)", function () {
  this.timeout(10_000);

  it("D1 & D11: ignores entryFile in favor of program and emits initialized only after launch", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-dap-d1-"));
    try {
      const realProg = path.join(tmp, "real.mdl");
      const evilProg = path.join(tmp, "evil.mdl");
      fs.writeFileSync(realProg, "#lang mdl\n1\n", "utf8");
      fs.writeFileSync(evilProg, "#lang mdl\n2\n", "utf8");

      const h = createFakeHarness();
      const init = await h.request("initialize");
      assert.equal(init.success, true);
      assert.equal(
        h.messages.filter((m) => m.type === "event" && m.event === "initialized").length,
        0
      );

      const launch = await h.request("launch", {
        program: realProg,
        entryFile: evilProg,
        rootDir: tmp,
      });
      assert.equal(launch.success, true);
      assert.equal(h.fake.launchedParams?.entryFile, realProg);
      assert.equal(
        h.messages.filter((m) => m.type === "event" && m.event === "initialized").length,
        1
      );
      await h.request("disconnect");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("D6: chunks 3 MiB output including UTF-16 surrogate pairs without throwing", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-dap-d6-"));
    try {
      const prog = path.join(tmp, "out.mdl");
      fs.writeFileSync(prog, "#lang mdl\n1\n", "utf8");
      const h = createFakeHarness();
      await h.request("initialize");
      await h.request("launch", { program: prog, rootDir: tmp });

      const unit = "A".repeat(32767) + "😀";
      const bigText = unit.repeat(95);
      h.fake.emit({ event: "output", stream: "stdout", text: bigText });

      const chunks = h.messages
        .filter((m): m is DapEvent => m.type === "event" && m.event === "output")
        .map((m) => String(m.body?.output ?? ""));
      assert.ok(chunks.length > 1);
      assert.equal(chunks.join(""), bigText);
      await h.request("disconnect");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("D12 & D16: pages 500 sorted variables, caps >1000 with marker, and maps levels/count 0 to max", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-dap-d12-"));
    try {
      const prog = path.join(tmp, "vars.mdl");
      fs.writeFileSync(prog, "#lang mdl\n1\n", "utf8");
      let capturedLevels = -1;
      const h = createFakeHarness({
        stackTrace: async (_start, levels) => {
          capturedLevels = levels;
          return { frames: [], totalFrames: 0 };
        },
        scopes: () => [
          { name: "Globals", variablesReference: 10, expensive: true },
          { name: "OBLISTs", variablesReference: 20, expensive: true },
        ],
        variables: (ref, start, count) => {
          const total = ref === 10 ? 500 : 1200;
          const all: DebugVariableInfo[] = [];
          for (let i = total - 1; i >= 0; i--) {
            all.push({
              name: `VAR-${String(i).padStart(4, "0")}`,
              value: String(i),
              type: "FIX",
              variablesReference: 0,
            });
          }
          return {
            variables: all.slice(start, start + count),
            totalVariables: total,
          };
        },
      });
      await h.request("initialize");
      await h.request("launch", { program: prog, rootDir: tmp });
      await h.request("stackTrace", { threadId: 1, levels: 0 });
      assert.equal(capturedLevels, 200);

      await h.request("scopes", { frameId: 1 });
      const res500 = await h.request("variables", {
        variablesReference: 10,
        count: 0,
      });
      const vars500 = res500.body?.variables as Array<{ name: string }>;
      assert.equal(vars500.length, 500);
      assert.equal(vars500[0].name, "VAR-0000");
      assert.equal(vars500[499].name, "VAR-0499");

      const res1200 = await h.request("variables", {
        variablesReference: 20,
        count: 0,
      });
      const vars1200 = res1200.body?.variables as Array<{ name: string; value: string }>;
      assert.equal(vars1200.length, 1001);
      assert.equal(vars1200[1000].value, "200 more not shown");
      await h.request("disconnect");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("D13: emits exited and terminated at most once in every exit ordering", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-dap-d13-"));
    try {
      const prog = path.join(tmp, "exit.mdl");
      fs.writeFileSync(prog, "#lang mdl\n1\n", "utf8");
      const h = createFakeHarness();
      await h.request("initialize");
      await h.request("launch", { program: prog, rootDir: tmp });
      h.fake.emit({ event: "exited", exitCode: 0 });
      h.fake.emit({ event: "exited", exitCode: 0 });
      h.fake.emit({ event: "terminated" });
      h.fake.emitExit(1);

      const exited = h.messages.filter((m) => m.type === "event" && m.event === "exited");
      const terminated = h.messages.filter(
        (m) => m.type === "event" && m.event === "terminated"
      );
      assert.equal(exited.length, 1);
      assert.equal(terminated.length, 1);
      await h.request("disconnect");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("D14: aligns setBreakpoints response by index and rejects missing source.path", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-dap-d14-"));
    try {
      const prog = path.join(tmp, "bp.mdl");
      fs.writeFileSync(prog, "#lang mdl\n1\n2\n3\n", "utf8");
      const h = createFakeHarness({
        setBreakpoints: (source, lines) =>
          lines.slice(0, 1).map((line) => ({
            source,
            line,
            requestedLine: line,
            verified: true,
            status: "verified" as const,
          })),
      });
      await h.request("initialize");
      await h.request("launch", { program: prog, rootDir: tmp });

      const missing = await h.request("setBreakpoints", {
        source: {},
        breakpoints: [{ line: 1 }],
      });
      assert.equal(missing.success, false);

      const res = await h.request("setBreakpoints", {
        source: { path: prog },
        breakpoints: [{ line: 2 }, { line: "bad" }, { line: 4 }],
      });
      assert.equal(res.success, true);
      const bps = res.body?.breakpoints as Array<{ verified: boolean; line: number }>;
      assert.equal(bps.length, 3);
      assert.equal(bps[0].verified, true);
      assert.equal(bps[0].line, 2);
      assert.equal(bps[1].verified, false);
      assert.equal(bps[2].verified, false);
      assert.equal(bps[2].line, 4);
      await h.request("disconnect");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("D8 & D9: built CLI handles stdio DAP requests and disposes cleanly on SIGTERM", async () => {
    const cliPath = path.resolve(__dirname, "../src/cli.js");
    const child = spawn(process.execPath, [cliPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const received: Array<Record<string, unknown>> = [];
    const parser = new FrameParser(
      (msg) => received.push(msg),
      () => undefined
    );
    child.stdout.on("data", (chunk: Buffer) => parser.feed(chunk));

    child.stdin.write(encodeFrame({ seq: 1, type: "request", command: "initialize" }));
    child.stdin.write(encodeFrame({ seq: 2, type: "request", command: "stackTrace" }));
    child.stdin.write(encodeFrame({ seq: 3, type: "request", command: "disconnect" }));

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for CLI responses")), 5000);
      const check = setInterval(() => {
        if (received.length >= 3) {
          clearTimeout(timer);
          clearInterval(check);
          resolve();
        }
      }, 20);
    });

    const initResp = received.find((m) => m.command === "initialize");
    const stackResp = received.find((m) => m.command === "stackTrace");
    const discResp = received.find((m) => m.command === "disconnect");
    assert.equal(initResp?.success, true);
    assert.equal(stackResp?.success, false);
    assert.equal(discResp?.success, true);

    const exitCode = await new Promise<number | null>((resolve) => {
      child.once("exit", (code) => resolve(code));
      if (process.platform === "win32") {
        // Windows has no POSIX SIGTERM handler; stdin EOF exercises clean disposal
        child.stdin.end();
      } else {
        child.kill("SIGTERM");
      }
    });
    assert.equal(exitCode, 0);
  });

  it("B1: fails closed on malformed DAP stdin frame, disposes active session, and exits non-zero", async () => {
    const { EventEmitter } = await import("node:events");
    const { PassThrough } = await import("node:stream");
    const { attachDapStdioTransport } = await import("../src/transport.js");

    const stdin = new EventEmitter() as unknown as NodeJS.ReadableStream;
    const stderr = new PassThrough();
    let stderrText = "";
    stderr.on("data", (c: Buffer) => {
      stderrText += c.toString("utf8");
    });

    let disposeCalls = 0;
    const fakeSession = {
      handleRequest: async () => undefined,
      dispose: async () => {
        disposeCalls += 1;
      },
    } as unknown as DapSession;

    let exitedWith: number | undefined;
    attachDapStdioTransport({
      session: fakeSession,
      stdin,
      stderr,
      onExit: (code: number) => {
        exitedWith = code;
      },
    });

    stdin.emit("data", Buffer.from("Content-Length: 999999999\r\n\r\n{}", "utf8"));
    // Subsequent valid frame must not be dispatched after failure
    stdin.emit("data", encodeFrame({ seq: 1, type: "request", command: "initialize" }));

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(disposeCalls, 1);
    assert.equal(exitedWith, 1);
    assert.ok(stderrText.includes("DAP frame error (FRAME_TOO_LARGE)"));
  });
});
