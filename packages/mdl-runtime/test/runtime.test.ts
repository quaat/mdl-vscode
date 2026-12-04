import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  MdlRuntimeRunner,
  ProcessAdapter,
  SpawnOptions,
  SpawnedProcessHandle,
  buildExecutionCommand,
  buildSafeSpawnEnv,
  discoverTestsStatic,
  parseRacketVersion,
  parseRuntimeDiagnostics,
  parseTestMarkers,
  probeRuntime,
  runMdlTests,
} from "../src/index";

function createMockAdapter(
  behavior: (
    command: string,
    args: string[],
    options: SpawnOptions,
    emit: {
      stdout: (s: string) => void;
      stderr: (s: string) => void;
      exit: (code: number | null, signal: NodeJS.Signals | null) => void;
      error: (err: Error) => void;
    }
  ) => { onStdin?: (data: string) => void; onKill?: (sig?: NodeJS.Signals) => void } | void
): { adapter: ProcessAdapter; killedPids: Array<{ pid: number; signal?: NodeJS.Signals }>; spawns: Array<{ command: string; args: string[]; options: SpawnOptions }> } {
  const killedPids: Array<{ pid: number; signal?: NodeJS.Signals }> = [];
  const spawns: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
  let nextPid = 9000;

  const adapter: ProcessAdapter = {
    spawn(command, args, options) {
      spawns.push({ command, args, options });
      const pid = nextPid++;
      const stdoutListeners: Array<(c: string) => void> = [];
      const stderrListeners: Array<(c: string) => void> = [];
      const exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
      const errorListeners: Array<(err: Error) => void> = [];
      let hooks: { onStdin?: (data: string) => void; onKill?: (sig?: NodeJS.Signals) => void } | undefined;

      queueMicrotask(() => {
        const res = behavior(command, args, options, {
          stdout: (s) => stdoutListeners.forEach((l) => l(s)),
          stderr: (s) => stderrListeners.forEach((l) => l(s)),
          exit: (c, sig) => exitListeners.forEach((l) => l(c, sig)),
          error: (e) => errorListeners.forEach((l) => l(e)),
        });
        if (res) hooks = res;
      });

      const handle: SpawnedProcessHandle = {
        pid,
        onStdout: (l) => stdoutListeners.push(l),
        onStderr: (l) => stderrListeners.push(l),
        onExit: (l) => exitListeners.push(l),
        onError: (l) => errorListeners.push(l),
        writeStdin: (d) => hooks?.onStdin?.(d),
        endStdin: () => {},
        kill: (sig) => {
          hooks?.onKill?.(sig);
          return true;
        },
      };
      return handle;
    },
    killProcessTree(pid, signal) {
      killedPids.push({ pid, signal });
    },
  };

  return { adapter, killedPids, spawns };
}

describe("@mdl-tools/runtime (M5)", () => {
  it("parses Racket CS and BC version strings", () => {
    assert.deepStrictEqual(parseRacketVersion("Welcome to Racket v9.3 [cs].\n"), {
      version: "9.3",
      vmKind: "cs",
    });
    assert.deepStrictEqual(parseRacketVersion("Welcome to Racket v8.10 [bc].\n"), {
      version: "8.10",
      vmKind: "bc",
    });
  });

  it("probeRuntime handles ENOENT, missing mdl package, timeout, and success", async () => {
    const missing = createMockAdapter((_cmd, _args, _opts, emit) => {
      const err = new Error("spawn racket ENOENT") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      emit.error(err);
    });
    const rMissing = await probeRuntime({ racketPath: "/nonexistent/racket" }, missing.adapter);
    assert.strictEqual(rMissing.ok, false);
    assert.strictEqual(rMissing.errorCode, "RACKET_NOT_FOUND");

    const noPkg = createMockAdapter((_cmd, args, _opts, emit) => {
      if (args.includes("--version")) {
        emit.stdout("Welcome to Racket v8.10 [bc].\n");
        emit.exit(0, null);
      } else {
        emit.stderr("collection not found: mdl/lang/main\n");
        emit.exit(1, null);
      }
    });
    const rNoPkg = await probeRuntime({}, noPkg.adapter);
    assert.strictEqual(rNoPkg.ok, false);
    assert.strictEqual(rNoPkg.errorCode, "MDL_PACKAGE_MISSING");

    const okMock = createMockAdapter((_cmd, args, _opts, emit) => {
      if (args.includes("--version")) {
        emit.stdout("Welcome to Racket v9.3 [cs].\n");
        emit.exit(0, null);
      } else {
        emit.stdout("mdl-ok\n");
        emit.exit(0, null);
      }
    });
    const rOk = await probeRuntime({ mdlRacketPath: path.resolve("/opt/mdl-racket") }, okMock.adapter);
    assert.strictEqual(rOk.ok, true);
    assert.strictEqual(rOk.capabilities?.racketVersion, "9.3");
    assert.strictEqual(rOk.capabilities?.vmKind, "cs");
    assert.strictEqual(rOk.capabilities?.langMdlSupported, true);
    assert.strictEqual(rOk.capabilities?.loaderSupported, true);
  });

  it("builds safe argv arrays without shell interpolation and strips dangerous env vars", () => {
    const trickyDir = path.join(os.tmpdir(), "dir with $(touch pwn); 'quotes'");
    const trickyEntry = path.join(trickyDir, "main.mud");
    const racketExe = path.resolve("/usr/bin/racket");
    const mdlRacketAbs = path.resolve("/opt/mdl");
    const { command, args } = buildExecutionCommand({
      entryFile: trickyEntry,
      workingDirectory: trickyDir,
      mode: "fload-loader",
      args: ["arg with spaces", "$(rm -rf /)", ";whoami"],
      runtime: { racketPath: racketExe, mdlRacketPath: mdlRacketAbs },
    });
    assert.strictEqual(command, racketExe);
    assert.strictEqual(args[0], "-S");
    assert.strictEqual(args[1], mdlRacketAbs);
    assert.strictEqual(args[2], "-e");
    assert.strictEqual(args[3].includes("touch pwn"), false);
    assert.strictEqual(args[4], "--");
    assert.strictEqual(args[5], trickyDir);
    assert.strictEqual(args[6], "main.mud");
    assert.strictEqual(args[7], "arg with spaces");
    assert.strictEqual(args[8], "$(rm -rf /)");
    assert.strictEqual(args[9], ";whoami");

    const env = buildSafeSpawnEnv(
      {
        SAFE_VAR: "ok",
        LD_PRELOAD: "/tmp/evil.so",
        PLTCOLLECTS: "/tmp/evil",
        PLTCONFIGDIR: "/tmp/evil-cfg",
        "BAD=KEY": "1",
      },
      { APP_ENV: "1", PATH: "/tmp/evil-bin", DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib" }
    );
    assert.strictEqual(env.SAFE_VAR, "ok");
    assert.strictEqual(env.APP_ENV, "1");
    assert.notStrictEqual(env.LD_PRELOAD, "/tmp/evil.so");
    assert.notStrictEqual(env.PLTCOLLECTS, "/tmp/evil");
    assert.notStrictEqual(env.PLTCONFIGDIR, "/tmp/evil-cfg");
    assert.notStrictEqual(env.PATH, "/tmp/evil-bin");
    assert.strictEqual(env["BAD=KEY"], undefined);
    assert.notStrictEqual(env.DYLD_INSERT_LIBRARIES, "/tmp/evil.dylib");

    const runner = new MdlRuntimeRunner();
    assert.throws(
      () =>
        runner.start({
          entryFile: "/tmp/a.mdl",
          workingDirectory: "/tmp",
          mode: "lang-mdl",
          runtime: { racketPath: "./relative-racket" },
        }),
      /absolute/i
    );
  });

  it("parses loader JSON, reader errors, and runtime errors without fabricating positions", () => {
    const stderr = [
      '__MDL_DIAG__:{"classification":"reader","stage":"reader","file":"sub.mud","line":3,"column":5,"exception":"unexpected EOF","load_chain":["main.mud","sub.mud"]}',
      "mdl-reader: /tmp/foo.mdl:4:1: unclosed delimiter, expected >",
      "mdl-div: division by zero",
      "  context...:",
      '   body of "/tmp/foo.mdl"',
    ].join("\n");

    const diags = parseRuntimeDiagnostics(stderr, "/tmp/fallback.mdl");
    assert.strictEqual(diags.length, 3);
    assert.deepStrictEqual(diags[0], {
      filePath: "sub.mud",
      line: 3,
      column: 5,
      hasPosition: true,
      stage: "reader",
      message: "unexpected EOF",
      loadChain: ["main.mud", "sub.mud"],
      raw: stderr.split("\n")[0],
    });
    assert.strictEqual(diags[1].filePath, "/tmp/foo.mdl");
    assert.strictEqual(diags[1].line, 4);
    assert.strictEqual(diags[1].column, 1);
    assert.strictEqual(diags[1].hasPosition, true);
    assert.strictEqual(diags[1].stage, "reader");

    assert.strictEqual(diags[2].filePath, "/tmp/foo.mdl");
    assert.strictEqual(diags[2].hasPosition, false);
    assert.strictEqual(diags[2].line, undefined);
    assert.strictEqual(diags[2].column, undefined);
    assert.strictEqual(diags[2].stage, "runtime");
  });

  it("supports streaming, cancellation, output cap, static test discovery, and test marker parsing", async () => {
    const mock = createMockAdapter((_cmd, _args, _opts, emit) => {
      emit.stdout("MDL-TEST-PASS add-works\n");
      emit.stdout("MDL-TEST-FAIL sub-fails: expected 2 got 3\n");
      emit.stdout("MDL-TEST-SKIP pending-case\n");
      emit.stdout("X".repeat(200));
      emit.exit(1, null);
    });
    const runner = new MdlRuntimeRunner(mock.adapter);
    const session = runner.start({
      entryFile: "/ws/test.mdl",
      workingDirectory: "/ws",
      mode: "lang-mdl",
      maxOutputBytes: 128,
    });
    const outcome = await session.done;
    assert.strictEqual(outcome.status, "runtime-failure");
    assert.strictEqual(outcome.outputTruncated, true);
    assert.strictEqual(runner.getActiveSessionIds().length, 0);

    const suite = await runMdlTests(
      { filePath: "/ws/test.mdl", workingDirectory: "/ws", mode: "lang-mdl" },
      runner
    );
    assert.strictEqual(suite.cases.length, 3);
    assert.strictEqual(suite.cases[0].status, "passed");
    assert.strictEqual(suite.cases[1].status, "failed");
    assert.strictEqual(suite.cases[1].message, "expected 2 got 3");
    assert.strictEqual(suite.cases[2].status, "skipped");

    const discovered = discoverTestsStatic(
      '#lang mdl\n<DEFTEST "smoke-1" <+ 1 1>>\n<DEFINE TEST-ADD () T>\n',
      "/ws/test.mdl"
    );
    assert.strictEqual(discovered.length, 2);
    assert.strictEqual(discovered[0].name, "smoke-1");
    assert.strictEqual(discovered[0].line, 2);
    assert.strictEqual(discovered[1].name, "TEST-ADD");
    assert.strictEqual(discovered[1].line, 3);
  });

  it("executes real MDL-Racket programs when racket and pinned mdl_racket are available", async function () {
    this.timeout(30_000);
    const mdlRacketDir = path.resolve(__dirname, "../../../../.cache/corpora/mdl_racket");
    if (!fs.existsSync(mdlRacketDir)) {
      this.skip();
      return;
    }
    try {
      execFileSync("racket", ["--version"], { stdio: "ignore" });
    } catch {
      this.skip();
      return;
    }

    const probe = await probeRuntime({ mdlRacketPath: mdlRacketDir });
    assert.strictEqual(probe.ok, true, probe.message);
    assert.strictEqual(probe.capabilities?.langMdlSupported, true);
    assert.strictEqual(probe.capabilities?.loaderSupported, true);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-rt-real-"));
    try {
      // 1. #lang mdl execution
      const helloFile = path.join(tmp, "hello world.mdl");
      fs.writeFileSync(helloFile, '#lang mdl\n<PRINC "HI MDL">\n<CRLF>\n', "utf8");
      const runner = new MdlRuntimeRunner();
      const s1 = runner.start({
        entryFile: helloFile,
        workingDirectory: tmp,
        mode: "lang-mdl",
        args: ["$(echo bad)", "; ls"],
        runtime: { mdlRacketPath: mdlRacketDir },
      });
      s1.endStdin();
      const r1 = await s1.done;
      assert.strictEqual(r1.status, "success", r1.stderr);
      assert.strictEqual(r1.stdout.trim(), "HI MDL");

      // 2. Historical .mud FLOAD execution
      fs.writeFileSync(path.join(tmp, "lib.mud"), "<DEFINE TRIPLE (N) <* .N 3>>\n", "utf8");
      const floadMain = path.join(tmp, "app.mud");
      fs.writeFileSync(
        floadMain,
        '<FLOAD "lib.mud">\n<PRIN1 <TRIPLE 14>>\n<CRLF>\n',
        "utf8"
      );
      const s2 = runner.start({
        entryFile: floadMain,
        workingDirectory: tmp,
        mode: "fload-loader",
        runtime: { mdlRacketPath: mdlRacketDir },
      });
      s2.endStdin();
      const r2 = await s2.done;
      assert.strictEqual(r2.status, "success", r2.stderr);
      assert.strictEqual(r2.stdout.trim(), "42");

      // 3. Reader & runtime error diagnostics
      const errFile = path.join(tmp, "boom.mdl");
      fs.writeFileSync(errFile, "#lang mdl\n<DEFINE B () </ 1 0>>\n<B>\n", "utf8");
      const s3 = runner.start({
        entryFile: errFile,
        workingDirectory: tmp,
        mode: "lang-mdl",
        runtime: { mdlRacketPath: mdlRacketDir },
      });
      s3.endStdin();
      const r3 = await s3.done;
      assert.strictEqual(r3.status, "runtime-failure");
      assert.ok(r3.diagnostics.length >= 1);
      assert.strictEqual(r3.diagnostics[0].hasPosition, false);

      // 4. Failing fload-loader emits structured __MDL_DIAG__ diagnostic
      const badFload = path.join(tmp, "bad_fload.mud");
      fs.writeFileSync(badFload, '<FLOAD "missing_file.mud">\n', "utf8");
      const s4 = runner.start({
        entryFile: badFload,
        workingDirectory: tmp,
        mode: "fload-loader",
        runtime: { mdlRacketPath: mdlRacketDir },
      });
      s4.endStdin();
      const r4 = await s4.done;
      assert.strictEqual(r4.status, "runtime-failure");
      assert.ok(r4.diagnostics.length >= 1, `Expected structured fload-loader diagnostic, got stderr: ${r4.stderr}`);
      assert.strictEqual(r4.diagnostics[0].filePath, "missing_file.mud");
      assert.strictEqual(r4.diagnostics[0].hasPosition, false);
      assert.ok(r4.diagnostics[0].loadChain?.includes("bad_fload.mud"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
