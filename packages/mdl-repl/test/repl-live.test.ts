/**
 * Real-subprocess tests: spawn the bundled `mdl-repl` CLI over pipes (non-TTY,
 * exactly as Emacs comint does) against a real MDL-Racket listener.
 *
 * Skipped when Racket/MDL-Racket listener support is unavailable, unless
 * MDL_REQUIRE_LISTENER=1. Set MDL_RACKET_DIR to use a checkout via `-S`.
 */
import * as assert from "node:assert";
import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { probeRuntime } from "@mdl-tools/runtime";

const CLI = path.resolve(__dirname, "..", "..", "dist", "mdl-repl.js");
const EXAMPLE_DIR = path.resolve(__dirname, "..", "..", "..", "..", "examples", "06-interactive-listener");
const mdlRacketDir = process.env.MDL_RACKET_DIR?.trim() || undefined;
const requireListener = process.env.MDL_REQUIRE_LISTENER === "1";

function runtimeArgs(): string[] {
  return mdlRacketDir ? ["--mdl-racket-path", mdlRacketDir] : [];
}

/** PIDs of listener processes whose command line names `root` (Linux /proc only). */
function listenerPidsFor(root: string): number[] {
  if (process.platform !== "linux") return [];
  const pids: number[] = [];
  for (const entry of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const cmd = fs.readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0");
      if (cmd.includes("mdl/listener-protocol") && cmd.includes(root)) pids.push(Number(entry));
    } catch {
      // process exited while scanning
    }
  }
  return pids;
}

async function waitUntil(pred: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

class ReplProcess {
  readonly child: ChildProcessWithoutNullStreams;
  out = "";
  err = "";
  private cursor = 0;
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined;

  constructor(readonly root: string, extraArgs: string[] = []) {
    this.child = spawn(process.execPath, [CLI, "--root", root, ...runtimeArgs(), ...extraArgs], {
      cwd: root,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (d: string) => {
      this.out += d;
    });
    this.child.stderr.on("data", (d: string) => {
      this.err += d;
    });
    this.exited = new Promise((resolve) => {
      this.child.on("close", (code, signal) => {
        this.exitInfo = { code, signal };
        resolve({ code, signal });
      });
    });
  }

  send(text: string): void {
    this.child.stdin.write(`${text}\n`);
  }

  /** Wait for `re` in stdout after the previous match; advances the cursor. */
  async expect(re: RegExp, timeoutMs = 20_000): Promise<RegExpExecArray> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const rest = this.out.slice(this.cursor);
      const m = re.exec(rest);
      if (m) {
        this.cursor += m.index + m[0].length;
        return m;
      }
      if (this.exitInfo || Date.now() > deadline) {
        throw new Error(
          `Expected ${re} ${this.exitInfo ? "before exit" : `within ${timeoutMs}ms`}.\n--- unmatched stdout ---\n${rest}\n--- stderr ---\n${this.err}`
        );
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** Send one line and wait for the output that precedes the next primary prompt. */
  async evalLine(line: string, timeoutMs = 20_000): Promise<string> {
    this.send(line);
    const m = await this.expect(/([\s\S]*?)MDL> /, timeoutMs);
    return m[1];
  }

  kill(): void {
    if (!this.exitInfo) this.child.kill("SIGKILL");
  }
}

describe("@mdl-tools/repl CLI against a real MDL-Racket listener", function () {
  this.timeout(90_000);
  const procs: ReplProcess[] = [];
  const temps: string[] = [];

  function tempRoot(): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mdl-repl-live-")));
    temps.push(dir);
    return dir;
  }

  async function startRepl(root: string, extraArgs: string[] = []): Promise<ReplProcess> {
    const p = new ReplProcess(root, extraArgs);
    procs.push(p);
    await p.expect(/MDL> /, 60_000);
    return p;
  }

  before(async function () {
    if (!fs.existsSync(CLI)) throw new Error(`Bundled CLI missing: ${CLI} (run npm run build)`);
    const probe = await probeRuntime({ mdlRacketPath: mdlRacketDir });
    if (!probe.ok || !probe.capabilities?.listenerSupported) {
      if (requireListener) {
        assert.fail(`MDL_REQUIRE_LISTENER=1 but the listener is unavailable: ${probe.message}`);
      }
      this.skip();
    }
  });

  afterEach(() => {
    for (const p of procs.splice(0)) p.kill();
  });

  after(() => {
    for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
  });

  it("negotiates capabilities, evaluates, and keeps persistent state", async () => {
    const root = tempRoot();
    const r = await startRepl(root);
    assert.match(r.out, /^MDL Interactive Listener\n; mdl-racket \S+ on Racket \S+ \[(cs|bc)\]; session root: /);
    assert.strictEqual(await r.evalLine("<+ 20 22>"), "42\n");
    assert.strictEqual(await r.evalLine("<SETG COUNTER 10>"), "10\n");
    assert.strictEqual(await r.evalLine("<SETG COUNTER <+ ,COUNTER 1>>"), "11\n");
    assert.strictEqual(await r.evalLine(",COUNTER"), "11\n");
    // Multiline definition with a continuation prompt.
    r.send("<DEFINE SQUARE (N)");
    await r.expect(/^\.\.\. {2}/);
    assert.strictEqual(await r.evalLine("    <* .N .N>>"), "#<FUNCTION>\n");
    assert.strictEqual(await r.evalLine("<SQUARE 12>"), "144\n");
    assert.strictEqual(await r.evalLine("<SQUARE <SQUARE <+ 1 2>>>"), "81\n");
    // Multiple forms on one line, in order.
    assert.strictEqual(await r.evalLine("<+ 1 1> <+ 2 2> <SQUARE 3>"), "2\n4\n9\n");
    r.send(":quit");
    assert.strictEqual((await r.exited).code, 0);
  });

  it("handles strings with delimiters, comments, reader constructs, and UTF-8", async () => {
    const r = await startRepl(tempRoot());
    assert.strictEqual(await r.evalLine('<SETG S "a<b>c(d)[e]">'), '"a<b>c(d)[e]"\n');
    assert.strictEqual(await r.evalLine('<LENGTH ,S> ;"a comment <with> delimiters"'), "11\n");
    assert.strictEqual(await r.evalLine(";<IGNORED FORM> <+ 1 2>"), "3\n");
    assert.strictEqual(await r.evalLine("%<+ 2 3>"), "5\n");
    assert.strictEqual(await r.evalLine("<TYPE '<+ 1 2>>"), "FORM\n");
    assert.strictEqual(await r.evalLine("<LENGTH \"!\\\"x\">"), "3\n");
    // UTF-8 source reaches MDL intact: three code points.
    assert.strictEqual(await r.evalLine('<LENGTH "λ→😀">'), "3\n");
    const err = await r.evalLine("<FOO-λ 1>");
    assert.match(err, /RUNTIME_ERROR \(runtime\): .*FOO-Λ/);
  });

  it("reports reader, compiler, and runtime errors and keeps the session usable", async () => {
    const r = await startRepl(tempRoot());
    await r.evalLine("<SETG KEEP 7>");
    assert.match(await r.evalLine("<+ 1 1>)"), /^2\n\*\* READER_ERROR \(reader\): .*\n\*\* {3}at <listener>:1:8\n$/);
    assert.match(await r.evalLine("<COND>"), /^\*\* COMPILER_ERROR \(compiler\): .*COND/);
    assert.match(await r.evalLine("<FOO 1>"), /^\*\* RUNTIME_ERROR \(runtime\): .*FOO/);
    assert.match(await r.evalLine(">"), /READER_ERROR/);
    assert.strictEqual(await r.evalLine(",KEEP"), "7\n");
  });

  it("refuses #lang module source and loads historical files relative to the root", async () => {
    const root = tempRoot();
    fs.mkdirSync(path.join(root, "lib"));
    fs.copyFileSync(path.join(EXAMPLE_DIR, "defs.mud"), path.join(root, "lib", "defs.mud"));
    fs.writeFileSync(path.join(root, "mod.mdl"), "#lang mdl\n<PRINC \"module\">\n");
    const r = await startRepl(root);
    assert.match(await r.evalLine(":load lib/defs.mud"), /; loaded lib\/defs\.mud \(\d+ expressions?\)\n/);
    assert.strictEqual(await r.evalLine("<SQUARE 7>"), "49\n");
    assert.strictEqual(await r.evalLine("<SUM-TO 10>"), "55\n");
    assert.strictEqual(await r.evalLine(",GREETING"), '"Hello from persistent MDL listener!"\n');
    assert.match(await r.evalLine(":load mod.mdl"), /UNSUPPORTED_MODE[\s\S]*racket FILE/);
    assert.match(await r.evalLine("#lang mdl"), /UNSUPPORTED_MODE/);
    assert.match(await r.evalLine(":load ../elsewhere.mud"), /FILE_NOT_FOUND|PATH_ESCAPE/);
    const located = await r.evalLine(
      ':eval {"source":"<+ 1\\n   <BAR>>","sourceName":"/src/x.mud","startLine":20,"startColumn":5}'
    );
    assert.match(located, /RUNTIME_ERROR[\s\S]*at \/src\/x\.mud:2\d:\d+/);
  });

  it("interrupts long-running evaluation (command and SIGINT) without losing the session", async () => {
    const r = await startRepl(tempRoot());
    await r.evalLine("<SETG COUNTER 1>");
    await r.evalLine("<SETG COUNTER <+ ,COUNTER 1>>");
    r.send("<REPEAT () <+ 1 1>>");
    await new Promise((res) => setTimeout(res, 500));
    r.send(":interrupt");
    assert.match((await r.expect(/([\s\S]*?)MDL> /))[1], /; interrupted\n/);
    assert.strictEqual(await r.evalLine("<+ 20 22>"), "42\n");
    if (process.platform !== "win32") {
      r.send("<REPEAT () <+ 1 1>>");
      await new Promise((res) => setTimeout(res, 500));
      r.child.kill("SIGINT");
      assert.match((await r.expect(/([\s\S]*?)MDL> /))[1], /; interrupted\n/);
    }
    assert.strictEqual(await r.evalLine(",COUNTER"), "2\n");
  });

  it("forwards typed lines to a program waiting for input, including type-ahead", async () => {
    const r = await startRepl(tempRoot());
    await r.evalLine("<SETG BUF <ISTRING 5>>");
    r.send("<PROG () <READSTRING ,BUF ,INCHAN> ,BUF>");
    r.send("hello");
    assert.strictEqual((await r.expect(/([\s\S]*?)MDL> /))[1], '"hello"\n');
    // Lines the program does not consume are REPL input afterwards (request correlation).
    r.send("<+ 1 2>");
    r.send("<+ 3 4>");
    r.send("<+ 5 6>");
    // A prompt appears only when the REPL is idle with nothing queued (a line
    // may still arrive while idle, so an intermediate prompt is allowed).
    const all = (await r.expect(/([\s\S]*?11\n)MDL> /))[1];
    assert.strictEqual(all.replace(/MDL> /g, ""), "3\n7\n11\n");
  });

  it("resets to a clean session", async () => {
    const root = tempRoot();
    const r = await startRepl(root);
    await r.evalLine("<SETG COUNTER 5>");
    const before = listenerPidsFor(root);
    assert.match(await r.evalLine(":reset"), /new listener session started/);
    assert.match(await r.evalLine(",COUNTER"), /RUNTIME_ERROR.*COUNTER/);
    if (process.platform === "linux") {
      const after = listenerPidsFor(root);
      assert.strictEqual(after.length, 1);
      assert.ok(!before.includes(after[0]), "reset must replace the listener process");
    }
  });

  for (const how of [":quit", "EOF", "SIGTERM", "SIGHUP"] as const) {
    it(`shuts down cleanly on ${how} without orphaned listener processes`, async function () {
      // Windows has no POSIX signals: ChildProcess.kill() terminates forcibly there.
      if (process.platform === "win32" && how.startsWith("SIG")) this.skip();
      const root = tempRoot();
      const r = await startRepl(root);
      assert.strictEqual(await r.evalLine("<+ 1 1>"), "2\n");
      if (process.platform === "linux") assert.strictEqual(listenerPidsFor(root).length, 1);
      if (how === ":quit") r.send(":quit");
      else if (how === "EOF") r.child.stdin.end();
      else r.child.kill(how);
      const info = await r.exited;
      assert.strictEqual(info.code, how === "SIGTERM" ? 143 : how === "SIGHUP" ? 129 : 0);
      await waitUntil(() => listenerPidsFor(root).length === 0, 10_000, "listener exit");
    });
  }

  it("listener exits on its own if the REPL is killed (stdin EOF), even mid-evaluation", async () => {
    const root = tempRoot();
    const r = await startRepl(root);
    r.send("<REPEAT () <+ 1 1>>");
    await new Promise((res) => setTimeout(res, 300));
    r.child.kill("SIGKILL");
    await r.exited;
    await waitUntil(() => listenerPidsFor(root).length === 0, 15_000, "orphan listener exit");
  });

  it("exits with code 1 and a diagnostic when the runtime cannot start", async () => {
    const p = new ReplProcess(tempRoot(), ["--racket", "/nonexistent/racket"]);
    procs.push(p);
    const info = await p.exited;
    assert.strictEqual(info.code, 1);
    assert.match(p.err, /failed to start the MDL listener/);
  });
});

describe("@mdl-tools/repl CLI utility modes", function () {
  this.timeout(60_000);

  function runCli(args: string[], input = ""): Promise<{ code: number | null; out: string; err: string }> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, ...args], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
      child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
      child.on("close", (code) => resolve({ code, out, err }));
      child.stdin.end(input);
    });
  }

  it("prints version and help, and rejects bad options with exit code 2", async () => {
    const v = await runCli(["--version"]);
    assert.strictEqual(v.code, 0);
    assert.match(v.out, /^mdl-repl \d+\.\d+\.\d+\n$/);
    const h = await runCli(["--help"]);
    assert.match(h.out, /--mdl-racket-path/);
    const bad = await runCli(["--bogus"]);
    assert.strictEqual(bad.code, 2);
  });

  it("extracts forms for editors as JSON over stdin", async () => {
    const res = await runCli(["--form-before", "19"], "<SETG X 1>\n<FOO ,X>\n");
    assert.deepStrictEqual(JSON.parse(res.out), { ok: true, start: 11, end: 19, source: "<FOO ,X>" });
  });

  it("--check reports listener support", async function () {
    const res = await runCli(["--check", ...runtimeArgs()]);
    if (res.code !== 0 && !requireListener) this.skip();
    assert.strictEqual(res.code, 0, res.out + res.err);
    assert.match(res.out, /listener: {4}protocol 1\.0/);
  });
});
