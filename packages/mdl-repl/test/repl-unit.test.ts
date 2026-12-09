import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type {
  ListenerCapabilities,
  ListenerEvalResult,
  ListenerOutputEvent,
  ListenerState,
  ListenerWaitingForInputEvent,
  SourceDescriptor,
} from "@mdl-tools/runtime";
import { MdlRepl, ReplSession } from "../src/repl";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const CAPS: ListenerCapabilities = {
  packageVersion: "9.9.9",
  racketVersion: "8.14",
  racketVm: "cs",
  protocolVersions: ["1.0"],
  persistentSession: true,
  supportedLoadModes: ["fload"],
  structuredResults: true,
  structuredDiagnostics: true,
  interruptSupported: true,
  programInputSupported: true,
};

class RpcError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}

/** Scripted fake listener session: each evaluate/load returns a pending deferred. */
class FakeSession implements ReplSession {
  state: ListenerState = "starting";
  readonly evals: Array<{ source: string; desc: string | SourceDescriptor | undefined; d: Deferred<ListenerEvalResult> }> = [];
  readonly loads: Array<{ relPath: string; d: Deferred<ListenerEvalResult> }> = [];
  readonly inputs: Array<{ data: string; eof: boolean; requestId?: string }> = [];
  interrupts = 0;
  shutdowns = 0;
  disposed = false;
  startError: Error | undefined;
  inputError: Error | undefined;
  private readonly outputL = new Set<(e: ListenerOutputEvent) => void>();
  private readonly waitL = new Set<(e: ListenerWaitingForInputEvent) => void>();
  private readonly exitL = new Set<(i: { code: number | null; signal: NodeJS.Signals | null }) => void>();

  async start(): Promise<ListenerCapabilities> {
    if (this.startError) {
      this.state = "failed";
      throw this.startError;
    }
    this.state = "ready";
    return CAPS;
  }
  evaluate(source: string, desc?: string | SourceDescriptor): Promise<ListenerEvalResult> {
    const d = deferred<ListenerEvalResult>();
    this.evals.push({ source, desc, d });
    return d.promise;
  }
  load(relPath: string): Promise<ListenerEvalResult> {
    const d = deferred<ListenerEvalResult>();
    this.loads.push({ relPath, d });
    return d.promise;
  }
  async interrupt(): Promise<{ interrupted: boolean }> {
    this.interrupts++;
    return { interrupted: true };
  }
  async sendInput(data: string, eof = false, requestId?: string): Promise<{ accepted: boolean }> {
    if (this.inputError) throw this.inputError;
    this.inputs.push({ data, eof, requestId });
    return { accepted: true };
  }
  async shutdown(): Promise<void> {
    this.shutdowns++;
    this.state = "stopped";
  }
  dispose(): void {
    this.disposed = true;
    this.state = "stopped";
  }
  getState(): ListenerState {
    return this.state;
  }
  onOutput(l: (e: ListenerOutputEvent) => void): () => void {
    this.outputL.add(l);
    return () => this.outputL.delete(l);
  }
  onWaitingForInput(l: (e: ListenerWaitingForInputEvent) => void): () => void {
    this.waitL.add(l);
    return () => this.waitL.delete(l);
  }
  onExit(l: (i: { code: number | null; signal: NodeJS.Signals | null }) => void): () => void {
    this.exitL.add(l);
    return () => this.exitL.delete(l);
  }
  emitOutput(text: string, stream: "stdout" | "stderr" = "stdout"): void {
    for (const l of this.outputL) l({ event: "output", stream, text });
  }
  emitWaiting(requestId: string): void {
    for (const l of this.waitL) l({ event: "waitingForInput", requestId });
  }
  emitExit(code: number): void {
    this.state = "failed";
    for (const l of this.exitL) l({ code, signal: null });
  }
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

function ok(...values: string[]): ListenerEvalResult {
  return { status: "ok", results: values.map((value) => ({ value, type: "FIX" })) };
}

function makeRepl(opts?: { rootDir?: string; showTypes?: boolean }): {
  repl: MdlRepl;
  sessions: FakeSession[];
  out: () => string;
  prompts: string[];
  flow: string[];
  nextStartError?: Error;
} {
  const sessions: FakeSession[] = [];
  let stdout = "";
  const prompts: string[] = [];
  const flow: string[] = [];
  const ctx = {
    repl: undefined as unknown as MdlRepl,
    sessions,
    out: () => stdout,
    prompts,
    flow,
    nextStartError: undefined as Error | undefined,
  };
  ctx.repl = new MdlRepl({
    rootDir: opts?.rootDir ?? os.tmpdir(),
    config: {},
    showTypes: opts?.showTypes ?? false,
    banner: true,
    createSession: () => {
      const s = new FakeSession();
      if (ctx.nextStartError) {
        s.startError = ctx.nextStartError;
        ctx.nextStartError = undefined;
      }
      sessions.push(s);
      return s;
    },
    io: {
      stdout: (t) => {
        stdout += t;
      },
      stderr: (t) => {
        stdout += t;
      },
      prompt: (p) => {
        prompts.push(p);
        stdout += p;
      },
      pauseInput: () => flow.push("pause"),
      resumeInput: () => flow.push("resume"),
    },
  });
  return ctx;
}

describe("@mdl-tools/repl REPL core (fake session)", () => {
  it("prints a banner and the primary prompt after capability negotiation", async () => {
    const ctx = makeRepl();
    assert.strictEqual(await ctx.repl.start(), true);
    assert.match(ctx.out(), /^MDL Interactive Listener\n; mdl-racket 9\.9\.9 on Racket 8\.14 \[cs\]/);
    assert.deepStrictEqual(ctx.prompts, ["MDL> "]);
  });

  it("exits with code 1 when the listener cannot start", async () => {
    const ctx = makeRepl();
    ctx.nextStartError = new RpcError("INCOMPATIBLE_RUNTIME", "no listener");
    assert.strictEqual(await ctx.repl.start(), false);
    assert.strictEqual(await ctx.repl.closed, 1);
    assert.match(ctx.out(), /failed to start the MDL listener: no listener/);
  });

  it("accumulates multiline input with a continuation prompt and evaluates complete forms", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    ctx.repl.handleLine("<DEFINE SQUARE (N)");
    assert.strictEqual(ctx.prompts.at(-1), "...  ");
    assert.strictEqual(ctx.sessions[0].evals.length, 0);
    ctx.repl.handleLine("    <* .N .N>>");
    assert.strictEqual(ctx.sessions[0].evals.length, 1);
    assert.strictEqual(ctx.sessions[0].evals[0].source, "<DEFINE SQUARE (N)\n    <* .N .N>>");
    ctx.sessions[0].evals[0].d.resolve({ status: "ok", results: [{ value: "#<FUNCTION>", type: "FUNCTION" }] });
    await tick();
    assert.match(ctx.out(), /#<FUNCTION>\nMDL> $/);
  });

  it("prints types when enabled and toggles with :types", async () => {
    const ctx = makeRepl({ showTypes: true });
    await ctx.repl.start();
    ctx.repl.handleLine("<+ 20 22>");
    ctx.sessions[0].evals[0].d.resolve(ok("42"));
    await tick();
    assert.match(ctx.out(), /42 {2}; FIX\n/);
    ctx.repl.handleLine(":types off");
    ctx.repl.handleLine("<+ 1 1>");
    ctx.sessions[0].evals[1].d.resolve(ok("2"));
    await tick();
    assert.match(ctx.out(), /MDL> 2\nMDL> $/);
  });

  it("treats ':' lines as commands only at the primary prompt in column 0", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    ctx.repl.handleLine(":nope");
    assert.match(ctx.out(), /UNKNOWN_COMMAND/);
    ctx.repl.handleLine(" :FOO");
    assert.strictEqual(ctx.sessions[0].evals[0].source, " :FOO");
    ctx.sessions[0].evals[0].d.resolve(ok("1"));
    await tick();
    ctx.repl.handleLine("<PRINC \"");
    ctx.repl.handleLine(":quit is just text here\">");
    assert.strictEqual(ctx.sessions[0].evals[1].source, "<PRINC \"\n:quit is just text here\">");
    assert.notStrictEqual(ctx.repl.getPhase(), "closed");
  });

  it("refuses #lang module source without contacting the listener", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    ctx.repl.handleLine("#lang mdl");
    assert.match(ctx.out(), /UNSUPPORTED_MODE/);
    assert.match(ctx.out(), /mdl-run-file/);
    ctx.repl.handleLine(':eval "#lang mdl\\n<+ 1 2>"');
    assert.strictEqual(ctx.sessions[0].evals.length, 0);
  });

  it("validates :eval payloads and forwards source descriptors", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    ctx.repl.handleLine(":eval <+ 1 2>");
    assert.match(ctx.out(), /INVALID_EVAL/);
    ctx.repl.handleLine(':eval {"source":"<+ 1 2>","startLine":0}');
    assert.match(ctx.out(), /must be a positive integer/);
    ctx.repl.handleLine(':eval {"source":"<FOO\\n  1>","sourceName":"/p/f.mud","startLine":7,"startColumn":3}');
    const ev = ctx.sessions[0].evals[0];
    assert.strictEqual(ev.source, "<FOO\n  1>");
    assert.deepStrictEqual(ev.desc, { sourceName: "/p/f.mud", startLine: 7, startColumn: 3 });
    ev.d.resolve({
      status: "error",
      results: [],
      error: { stage: "runtime", code: "RUNTIME_ERROR", message: "boom", file: "/p/f.mud", line: 7, column: 3 },
    });
    await tick();
    assert.match(ctx.out(), /\*\* RUNTIME_ERROR \(runtime\): boom\n\*\* {3}at \/p\/f\.mud:7:3\n/);
    ctx.repl.handleLine(':eval "<+ 1\\n 2>"');
    assert.strictEqual(ctx.sessions[0].evals[1].source, "<+ 1\n 2>");
  });

  it("queues lines typed during evaluation and delivers them only when the program asks", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    ctx.repl.handleLine("<READSTRING <ISTRING 5> ,INCHAN>");
    const s = ctx.sessions[0];
    ctx.repl.handleLine("hello");
    ctx.repl.handleLine(":load not-a-command-while-busy");
    ctx.repl.handleLine("<+ 1 1>");
    await tick();
    assert.strictEqual(s.inputs.length, 0, "nothing delivered before waitingForInput");
    s.emitWaiting("7");
    await tick();
    assert.deepStrictEqual(s.inputs, [{ data: "hello\n", eof: false, requestId: "7" }]);
    s.emitWaiting("7");
    await tick();
    assert.strictEqual(s.inputs[1].data, ":load not-a-command-while-busy\n");
    s.evals[0].d.resolve(ok("5"));
    await tick();
    // Unconsumed type-ahead becomes REPL input after the evaluation.
    assert.strictEqual(s.evals.length, 2);
    assert.strictEqual(s.evals[1].source, "<+ 1 1>");
  });

  it("handles exactly ':interrupt' and ':eof' immediately while busy", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    const s = ctx.sessions[0];
    ctx.repl.handleLine("<READSTRING <ISTRING 5> ,INCHAN>");
    ctx.repl.handleLine(":eof");
    s.emitWaiting("3");
    await tick();
    assert.deepStrictEqual(s.inputs, [{ data: "", eof: true, requestId: "3" }]);
    s.evals[0].d.resolve(ok("0"));
    await tick();
    ctx.repl.handleLine("<REPEAT () <+ 1 1>>");
    ctx.repl.handleLine(" :interrupt");
    assert.strictEqual(s.interrupts, 0, "only the exact line is reserved");
    ctx.repl.handleLine(":interrupt");
    await tick();
    assert.strictEqual(s.interrupts, 1);
    s.evals[1].d.resolve({ status: "interrupted", results: [], error: { stage: "runtime", code: "INTERRUPTED", message: "x" } });
    await tick();
    assert.match(ctx.out(), /; interrupted\n/);
    // The queued " :interrupt" line was never consumed, so it is now REPL input (MDL text).
    assert.strictEqual(s.evals[2].source, " :interrupt");
  });

  it("SIGINT interrupts evaluation, or discards incomplete input when idle", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    const s = ctx.sessions[0];
    ctx.repl.handleLine("<FOO");
    ctx.repl.handleInterrupt();
    assert.match(ctx.out(), /; incomplete input discarded\nMDL> $/);
    ctx.repl.handleLine("<+ 1 1>");
    assert.strictEqual(s.evals[0].source, "<+ 1 1>");
    ctx.repl.handleInterrupt();
    ctx.repl.handleInterrupt();
    await tick();
    assert.strictEqual(s.interrupts, 1);
    assert.match(ctx.out(), /interrupt already requested/);
  });

  it("delivers EOF to a waiting program when stdin ends, then exits after evaluation", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    const s = ctx.sessions[0];
    ctx.repl.handleLine("<READSTRING <ISTRING 5> ,INCHAN>");
    ctx.repl.handleEof();
    s.emitWaiting("9");
    await tick();
    assert.deepStrictEqual(s.inputs, [{ data: "", eof: true, requestId: "9" }]);
    s.evals[0].d.resolve(ok("0"));
    assert.strictEqual(await ctx.repl.closed, 0);
    assert.strictEqual(s.shutdowns, 1);
  });

  it("evaluates an unfinished form at EOF so the MDL reader reports it", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    const s = ctx.sessions[0];
    ctx.repl.handleLine("<+ 1");
    ctx.repl.handleEof();
    assert.strictEqual(s.evals[0].source, "<+ 1");
    s.evals[0].d.resolve({ status: "error", results: [], error: { stage: "reader", code: "READER_ERROR", message: "unclosed" } });
    assert.strictEqual(await ctx.repl.closed, 0);
  });

  it("requeues input the program did not accept because evaluation already ended", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    const s = ctx.sessions[0];
    ctx.repl.handleLine("<READSTRING <ISTRING 5> ,INCHAN>");
    s.inputError = new RpcError("NOT_WAITING_FOR_INPUT", "idle");
    ctx.repl.handleLine("<+ 2 2>");
    s.emitWaiting("1");
    await tick();
    s.inputError = undefined;
    s.evals[0].d.resolve(ok("0"));
    await tick();
    assert.strictEqual(s.evals[1].source, "<+ 2 2>");
  });

  it("prints program output separately and starts results on a fresh line", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    const s = ctx.sessions[0];
    ctx.repl.handleLine('<PRINC "hi">');
    s.emitOutput("hi");
    s.evals[0].d.resolve({ status: "ok", results: [{ value: '"hi"', type: "STRING" }] });
    await tick();
    assert.match(ctx.out(), /MDL> hi\n"hi"\nMDL> $/);
  });

  it(":reset replaces the session; :quit shuts it down", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    ctx.repl.handleLine(":reset");
    ctx.repl.handleLine("<+ 1 1>"); // typed while resetting: queued
    await tick();
    await tick();
    assert.strictEqual(ctx.sessions.length, 2);
    assert.strictEqual(ctx.sessions[0].shutdowns, 1);
    assert.match(ctx.out(), /new listener session started/);
    assert.strictEqual(ctx.sessions[1].evals[0].source, "<+ 1 1>");
    ctx.sessions[1].evals[0].d.resolve(ok("2"));
    await tick();
    ctx.repl.handleLine(":quit");
    assert.strictEqual(await ctx.repl.closed, 0);
    assert.strictEqual(ctx.sessions[1].shutdowns, 1);
  });

  it("ends the REPL when MDL <QUIT> is evaluated", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    ctx.repl.handleLine("<QUIT>");
    ctx.sessions[0].evals[0].d.resolve({ status: "ok", results: [], quit: true });
    assert.strictEqual(await ctx.repl.closed, 0);
    assert.match(ctx.out(), /<QUIT> was evaluated/);
  });

  it("reports an unexpected listener exit and requires an explicit :reset", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    ctx.sessions[0].emitExit(1);
    assert.match(ctx.out(), /listener process exited \(code=1/);
    ctx.repl.handleLine("<+ 1 1>");
    assert.match(ctx.out(), /NO_SESSION/);
    assert.strictEqual(ctx.sessions[0].evals.length, 0);
    ctx.repl.handleLine(":reset");
    await tick();
    await tick();
    ctx.repl.handleLine("<+ 1 1>");
    assert.strictEqual(ctx.sessions[1].evals.length, 1);
  });

  it(":load resolves files against the session root and refuses paths outside it", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-repl-unit-"));
    try {
      fs.mkdirSync(path.join(root, "sub"));
      fs.writeFileSync(path.join(root, "sub", "my defs.mud"), "<SETG X 1>\n");
      const ctx = makeRepl({ rootDir: root });
      await ctx.repl.start();
      ctx.repl.handleLine(':load "sub/my defs.mud"');
      assert.strictEqual(ctx.sessions[0].loads[0].relPath, path.join("sub", "my defs.mud"));
      ctx.sessions[0].loads[0].d.resolve({ status: "ok", results: [], completedExpressions: 1 });
      await tick();
      assert.match(ctx.out(), /; loaded sub\/my defs\.mud \(1 expression\)/);
      ctx.repl.handleLine(":load ../outside.mud");
      assert.match(ctx.out(), /FILE_NOT_FOUND|PATH_ESCAPE/);
      ctx.repl.handleLine(`:load ${path.dirname(root)}`);
      assert.match(ctx.out(), /PATH_ESCAPE/);
      ctx.repl.handleLine(":load missing.mud");
      assert.match(ctx.out(), /FILE_NOT_FOUND/);
      assert.strictEqual(ctx.sessions[0].loads.length, 1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("prompts only once queued type-ahead has been processed", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    const s = ctx.sessions[0];
    ctx.repl.handleLine("<+ 1 2>");
    ctx.repl.handleLine("<+ 3 4>");
    ctx.repl.handleLine("<+ 5 6>");
    const promptsBefore = ctx.prompts.length;
    s.evals[0].d.resolve(ok("3"));
    await tick();
    s.evals[1].d.resolve(ok("7"));
    await tick();
    assert.strictEqual(ctx.prompts.length, promptsBefore, "no prompt while queued input is still running");
    s.evals[2].d.resolve(ok("11"));
    await tick();
    assert.strictEqual(ctx.prompts.length, promptsBefore + 1);
    assert.match(ctx.out(), /3\n7\n11\nMDL> $/);
  });

  it("pauses input at the high-water mark and resumes once drained", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    const s = ctx.sessions[0];
    ctx.repl.handleLine("<READSTRING <ISTRING 5> ,INCHAN>");
    for (let i = 0; i < 300; i++) ctx.repl.handleLine(`line ${i}`);
    assert.deepStrictEqual(ctx.flow, ["pause"]);
    for (let i = 0; i < 300 - 63; i++) {
      s.emitWaiting(String(i));
      await tick();
    }
    assert.deepStrictEqual(ctx.flow, ["pause", "resume"]);
    assert.strictEqual(s.inputs.length, 300 - 63);
    assert.strictEqual(s.inputs[299 - 63].data, `line ${299 - 63}\n`);
  });

  it("keeps the input request after a failed delivery and refuses oversized lines", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    const s = ctx.sessions[0];
    ctx.repl.handleLine("<READSTRING <ISTRING 5> ,INCHAN>");
    s.inputError = new RpcError("CONTROL_TIMEOUT", "slow");
    ctx.repl.handleLine("first");
    s.emitWaiting("4");
    await tick();
    assert.match(ctx.out(), /\*\* CONTROL_TIMEOUT.*program input was not delivered/);
    s.inputError = undefined;
    ctx.repl.handleLine("x".repeat(70 * 1024));
    ctx.repl.handleLine("second");
    await tick();
    assert.match(ctx.out(), /INPUT_TOO_LARGE/);
    assert.deepStrictEqual(s.inputs, [{ data: "second\n", eof: false, requestId: "4" }]);
  });

  it("exits with code 1 at EOF when an unfinished form has no session to go to", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    ctx.sessions[0].emitExit(1);
    ctx.repl.handleLine("<+ 1");
    ctx.repl.handleEof();
    assert.strictEqual(await ctx.repl.closed, 1);
    assert.match(ctx.out(), /NO_SESSION/);
  });

  it("does not repeat the prompt on SIGINT when idle without a terminal", async () => {
    const ctx = makeRepl();
    await ctx.repl.start();
    const before = ctx.out();
    ctx.repl.handleInterrupt();
    assert.strictEqual(ctx.out(), before);
  });
});
