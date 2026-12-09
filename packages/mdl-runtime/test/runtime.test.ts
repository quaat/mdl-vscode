import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  ExecutableResolutionError,
  MdlRuntimeRunner,
  ProcessAdapter,
  SpawnOptions,
  SpawnedProcessHandle,
  aggregateTestSuite,
  buildExecutionCommand,
  buildSafeSpawnEnv,
  discoverTestsStatic,
  discoverTestsStaticDetailed,
  parseRacketVersion,
  parseRuntimeDiagnostics,
  parseTestMarkers,
  probeRuntime,
  resolveTrustedExecutable,
  runMdlTests,
} from "../src/index";

const stubResolver = (configured?: string): string => (configured ?? "").trim() || "/usr/bin/racket";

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
): {
  adapter: ProcessAdapter;
  killedPids: Array<{ pid: number; signal?: NodeJS.Signals }>;
  spawns: Array<{ command: string; args: string[]; options: SpawnOptions }>;
} {
  const killedPids: Array<{ pid: number; signal?: NodeJS.Signals }> = [];
  const spawns: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
  let nextPid = 9000;

  const adapter: ProcessAdapter = {
    spawn(command, args, options) {
      spawns.push({ command, args, options });
      const pid = nextPid++;
      const stdoutListeners: Array<(c: Buffer) => void> = [];
      const stderrListeners: Array<(c: Buffer) => void> = [];
      const exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
      const errorListeners: Array<(err: Error) => void> = [];
      let hooks: { onStdin?: (data: string) => void; onKill?: (sig?: NodeJS.Signals) => void } | undefined;

      queueMicrotask(() => {
        const res = behavior(command, args, options, {
          stdout: (s) => {
            const b = Buffer.from(s, "utf8");
            stdoutListeners.forEach((l) => l(b));
          },
          stderr: (s) => {
            const b = Buffer.from(s, "utf8");
            stderrListeners.forEach((l) => l(b));
          },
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
      return Promise.resolve();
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

  it("resolveTrustedExecutable enforces absolute, verified, non-CWD-hijackable executables", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-exe-res-"));
    try {
      const binDir = path.join(tmp, "bin with spaces");
      const workDir = path.join(tmp, "workspace");
      fs.mkdirSync(binDir, { recursive: true });
      fs.mkdirSync(workDir, { recursive: true });

      const exeName = process.platform === "win32" ? "racket.exe" : "racket";
      const validExe = path.join(binDir, exeName);
      const nonExec = path.join(binDir, "not-exec");
      const workspaceLocal = path.join(workDir, exeName);

      fs.writeFileSync(validExe, "#!/bin/sh\necho ok\n", "utf8");
      fs.writeFileSync(nonExec, "data", "utf8");
      fs.writeFileSync(workspaceLocal, "#!/bin/sh\necho pwn\n", "utf8");
      if (process.platform !== "win32") {
        fs.chmodSync(validExe, 0o755);
        fs.chmodSync(nonExec, 0o644);
        fs.chmodSync(workspaceLocal, 0o755);
      }

      // 1. Absolute executable with spaces resolves to itself
      const expectedExe = fs.realpathSync.native(validExe);
      assert.strictEqual(resolveTrustedExecutable(validExe), expectedExe);

      // 2. Bare command resolves via absolute PATH entry (never returns unresolved bare name)
      const resolved = resolveTrustedExecutable("racket", { PATH: binDir, PATHEXT: ".EXE" });
      assert.strictEqual(resolved, expectedExe);
      assert.strictEqual(path.isAbsolute(resolved), true);

      if (process.platform === "win32") {
        // Windows direct spawn (shell: false) must reject .cmd/.bat batch shims
        const cmdShim = path.join(binDir, "shim.cmd");
        fs.writeFileSync(cmdShim, "@echo off\r\n", "utf8");
        assert.throws(
          () => resolveTrustedExecutable(cmdShim, { PATHEXT: ".CMD;.EXE" }),
          (err: unknown) => err instanceof ExecutableResolutionError && err.code === "INVALID_EXECUTABLE"
        );
      }

      // 3. Relative PATH entry "." or workspace-local binary is never used
      const oldCwd = process.cwd();
      process.chdir(workDir);
      try {
        assert.throws(
          () => resolveTrustedExecutable("racket", { PATH: `.${path.delimiter}relative/bin`, PATHEXT: ".EXE" }),
          (err: unknown) => err instanceof ExecutableResolutionError && err.code === "RACKET_NOT_FOUND"
        );
      } finally {
        process.chdir(oldCwd);
      }

      // 4. Relative path with slash is rejected as INVALID_EXECUTABLE
      assert.throws(
        () => resolveTrustedExecutable("./racket"),
        (err: unknown) => err instanceof ExecutableResolutionError && err.code === "INVALID_EXECUTABLE"
      );

      // 5. Missing absolute executable -> RACKET_NOT_FOUND
      assert.throws(
        () => resolveTrustedExecutable(path.join(tmp, "does-not-exist")),
        (err: unknown) => err instanceof ExecutableResolutionError && err.code === "RACKET_NOT_FOUND"
      );

      // 6. Directory or non-executable file -> INVALID_EXECUTABLE
      assert.throws(
        () => resolveTrustedExecutable(binDir),
        (err: unknown) => err instanceof ExecutableResolutionError && err.code === "INVALID_EXECUTABLE"
      );
      if (process.platform !== "win32") {
        assert.throws(
          () => resolveTrustedExecutable(nonExec),
          (err: unknown) => err instanceof ExecutableResolutionError && err.code === "INVALID_EXECUTABLE"
        );
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("probeRuntime handles ENOENT, missing mdl package, timeout, and success", async () => {
    const missing = createMockAdapter((_cmd, _args, _opts, emit) => {
      const err = new Error("spawn racket ENOENT") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      emit.error(err);
    });
    const rMissing = await probeRuntime(
      { racketPath: "/nonexistent/racket" },
      missing.adapter,
      stubResolver
    );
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
    const rNoPkg = await probeRuntime({}, noPkg.adapter, stubResolver);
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
    const rOk = await probeRuntime(
      { mdlRacketPath: path.resolve("/opt/mdl-racket") },
      okMock.adapter,
      stubResolver
    );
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
    const { command, args } = buildExecutionCommand(
      {
        entryFile: trickyEntry,
        workingDirectory: trickyDir,
        mode: "fload-loader",
        args: ["arg with spaces", "$(rm -rf /)", ";whoami"],
        runtime: { racketPath: racketExe, mdlRacketPath: mdlRacketAbs },
      },
      stubResolver
    );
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

  it("enforces deterministic test aggregation contract without false positives", async () => {
    const baseOutcome = {
      sessionId: "s1",
      status: "success" as const,
      exitCode: 0,
      signal: null,
      stdout: "",
      stderr: "",
      outputTruncated: false,
      diagnostics: [],
      durationMs: 10,
    };

    // 1. MDL-TEST-FAIL with exit code 0 must STILL fail the suite
    const failOnExit0 = aggregateTestSuite(
      ["T1"],
      baseOutcome,
      parseTestMarkers("MDL-TEST-FAIL T1: assertion failed\n")
    );
    assert.strictEqual(failOnExit0.status, "failed");

    // 2. Missing discovered test receives terminal failed result & fails suite
    const missingDiscovered = aggregateTestSuite(
      ["T1", "T2"],
      baseOutcome,
      parseTestMarkers("MDL-TEST-PASS T1\n")
    );
    assert.strictEqual(missingDiscovered.status, "failed");
    assert.deepStrictEqual(missingDiscovered.missingTests, ["T2"]);
    assert.strictEqual(missingDiscovered.cases.find((c) => c.name === "T2")?.status, "failed");

    // 3. Malformed marker fails suite
    const malformed = aggregateTestSuite(
      ["T1"],
      baseOutcome,
      parseTestMarkers("MDL-TEST-PASS T1\nMDL-TEST-BOGUS oops\n")
    );
    assert.strictEqual(malformed.status, "failed");

    // 4. Duplicate marker fails suite and collapses PASS+FAIL into a single failed case
    const dup = aggregateTestSuite(
      ["T1"],
      baseOutcome,
      parseTestMarkers("MDL-TEST-PASS T1\nMDL-TEST-FAIL T1: later failure\n")
    );
    assert.strictEqual(dup.status, "failed");
    assert.strictEqual(dup.cases.length, 1);
    assert.strictEqual(dup.cases.find((c) => c.name === "T1")?.status, "failed");

    // 5. Truncated output fails suite
    const truncated = aggregateTestSuite(
      ["T1"],
      { ...baseOutcome, outputTruncated: true },
      parseTestMarkers("MDL-TEST-PASS T1\n")
    );
    assert.strictEqual(truncated.status, "failed");

    // 6. Timeout/cancel preserve suite status
    assert.strictEqual(
      aggregateTestSuite(["T1"], { ...baseOutcome, status: "timeout" }, parseTestMarkers("")).status,
      "timeout"
    );
    assert.strictEqual(
      aggregateTestSuite(["T1"], { ...baseOutcome, status: "cancelled" }, parseTestMarkers("")).status,
      "cancelled"
    );

    // 7. Mocked runMdlTests integration + static discovery
    const mock = createMockAdapter((_cmd, _args, _opts, emit) => {
      emit.stdout("MDL-TEST-PASS add-works\n");
      emit.stdout("MDL-TEST-FAIL sub-fails: expected 2 got 3\n");
      emit.stdout("MDL-TEST-SKIP pending-case\n");
      emit.exit(1, null);
    });
    const runner = new MdlRuntimeRunner(mock.adapter, stubResolver);
    const suite = await runMdlTests(
      {
        filePath: "/ws/test.mdl",
        workingDirectory: "/ws",
        mode: "lang-mdl",
        discoveredNames: ["add-works", "sub-fails", "pending-case"],
      },
      runner
    );
    assert.strictEqual(suite.status, "failed");
    assert.strictEqual(suite.cases.length, 3);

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
    this.timeout(90_000);
    const requireRacket = process.env.MDL_REQUIRE_RACKET === "1";
    const mdlRacketDir = path.resolve(__dirname, "../../../../.cache/corpora/mdl_racket");
    if (!fs.existsSync(mdlRacketDir)) {
      if (requireRacket) throw new Error(`Missing pinned mdl_racket at ${mdlRacketDir}`);
      this.skip();
      return;
    }
    try {
      execFileSync("racket", ["--version"], { stdio: "ignore" });
    } catch {
      if (requireRacket) throw new Error("MDL_REQUIRE_RACKET=1 is set but racket is not installed");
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

  it("enforces empty-suite, duplicate-discovered, malformed-name, and discovery-truncation contracts", () => {
    const baseOutcome = {
      sessionId: "s-1",
      status: "success" as const,
      exitCode: 0,
      signal: null,
      stdout: "",
      stderr: "",
      outputTruncated: false,
      diagnostics: [],
      durationMs: 10,
    };

    // 1. Empty suite (0 discovered + 0 reported) -> "no-tests" (never "passed")
    const emptySuite = aggregateTestSuite([], baseOutcome, parseTestMarkers(""));
    assert.strictEqual(emptySuite.status, "no-tests");

    // 2. Duplicate discovered names -> "failed"
    const dupDiscovered = aggregateTestSuite(
      ["TEST-DUP", "TEST-DUP"],
      baseOutcome,
      parseTestMarkers("MDL-TEST-PASS TEST-DUP\n")
    );
    assert.strictEqual(dupDiscovered.status, "failed");
    assert.strictEqual(dupDiscovered.cases.find((c) => c.name === "TEST-DUP")?.status, "failed");

    // 3. Malformed marker names (empty name after prefix) -> "failed"
    const malformed = aggregateTestSuite(
      ["T1"],
      baseOutcome,
      parseTestMarkers("MDL-TEST-PASS T1\nMDL-TEST-PASS   \nMDL-TEST-FAIL : missing name\n")
    );
    assert.strictEqual(malformed.status, "failed");

    // 4. Static discovery truncation above MAX_STATIC_DISCOVERED_TESTS (500)
    const manyTests = Array.from({ length: 505 }, (_, i) => `<DEFTEST "T-${i}" T>`).join("\n");
    const detailed = discoverTestsStaticDetailed(manyTests, "/ws/many.test.mdl");
    assert.strictEqual(detailed.truncated, true);
    assert.strictEqual(detailed.tests.length, 500);
  });

  it("A2: validates zero-arg DEFINE TEST-* candidates, decodes DEFTEST escapes, and flags duplicates", () => {
    const src = [
      '<DEFINE TEST-ZERO () T>',
      '<DEFINE TEST-OPT ("OPTIONAL" X) T>',
      '<DEFINE TEST-AUX ("AUX" (Y 1)) T>',
      '<DEFINE TEST-ACT ACT () T>',
      '<DEFINE TEST-REQ-ARG (X) .X>',
      '<DEFINE TEST-BAD-ARGLIST "not-a-list">',
      '<DEFTEST "escaped\\"name\\\\here" T>',
      '<DEFINE TEST-ZERO () T>',
    ].join("\n");

    const res = discoverTestsStaticDetailed(src, "/ws/suite.test.mdl");
    assert.deepStrictEqual(
      res.tests.map((t) => ({ name: t.name, kind: t.kind, candidateKind: t.candidateKind, duplicate: t.duplicate })),
      [
        { name: "TEST-ZERO", kind: "define-test", candidateKind: "define-test", duplicate: true },
        { name: "TEST-OPT", kind: "define-test", candidateKind: "define-test", duplicate: undefined },
        { name: "TEST-AUX", kind: "define-test", candidateKind: "define-test", duplicate: undefined },
        { name: "TEST-ACT", kind: "define-test", candidateKind: "define-test", duplicate: undefined },
        { name: 'escaped"name\\here', kind: "deftest", candidateKind: "static-candidate", duplicate: undefined },
        { name: "TEST-ZERO", kind: "define-test", candidateKind: "define-test", duplicate: true },
      ]
    );
    assert.deepStrictEqual(res.skippedNonZeroArg, ["TEST-REQ-ARG", "TEST-BAD-ARGLIST"]);
    assert.deepStrictEqual(res.duplicateNames, ["TEST-ZERO"]);
  });

  it("A3: parses versioned MDL-TEST-V2 markers unambiguously and tracks malformed lines", () => {
    const stdout = [
      'MDL-TEST-V2 {"name":"suite:colon:case","status":"failed","message":"expected 42: got 0"}',
      'MDL-TEST-V2 {"name":"suite:pass","status":"passed"}',
      'MDL-TEST-V2 {"name":"suite:skip","status":"skipped"}',
      'MDL-TEST-V2 not-json',
      'MDL-TEST-V2 {"name":"","status":"passed"}',
      'MDL-TEST-V2 {"name":"bad-status","status":"unknown"}',
      'MDL-TEST-FAIL legacy-name: failed msg: with colons',
      'MDL-TEST-FAIL missing-colon-only',
    ].join("\n");

    const parsed = parseTestMarkers(stdout);
    assert.deepStrictEqual(parsed.cases, [
      { name: "suite:colon:case", status: "failed", message: "expected 42: got 0" },
      { name: "suite:pass", status: "passed" },
      { name: "suite:skip", status: "skipped" },
      { name: "legacy-name", status: "failed", message: "failed msg: with colons" },
    ]);
    assert.strictEqual(parsed.malformedLines.length, 4);
    assert.deepStrictEqual(parsed.duplicateNames, []);
  });

  it("A4: non-short-circuiting example pattern executes second test even when first test fails", async function () {
    this.timeout(15_000);
    const mdlRacketPath =
      process.env.MDL_RACKET_DIR ?? path.resolve(__dirname, "../../../../.cache/corpora/mdl_racket");
    const probe = await probeRuntime({ mdlRacketPath });
    if (!probe.ok) {
      if (process.env.MDL_CI_STRICT === "1" && process.env.MDL_REQUIRE_RACKET === "1") {
        assert.fail(`Racket runtime is required in strict CI: ${probe.message}`);
      }
      this.skip();
      return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-m70-a4-"));
    try {
      const testFile = path.join(tmpDir, "nonshort.test.mdl");
      fs.writeFileSync(
        testFile,
        [
          "#lang mdl",
          "",
          "<DEFINE TEST-ONE ()",
          '  <PRINC "MDL-TEST-FAIL TEST-ONE: intentional failure">',
          "  <CRLF>",
          "  #FALSE ()>",
          "",
          "<DEFINE TEST-TWO ()",
          '  <PRINC "MDL-TEST-PASS TEST-TWO">',
          "  <CRLF>",
          "  T>",
          "",
          "<PROG ((R1 <TEST-ONE>) (R2 <TEST-TWO>))",
          "  <COND (<AND .R1 .R2> T)",
          '        (T <ERROR TEST-FAILURE "One or more MDL tests failed">)>>',
          "",
        ].join("\n"),
        "utf8"
      );

      const runner = new MdlRuntimeRunner();
      const suite = await runMdlTests(
        {
          filePath: testFile,
          workingDirectory: tmpDir,
          mode: "lang-mdl",
          runtime: { mdlRacketPath },
          discoveredNames: ["TEST-ONE", "TEST-TWO"],
        },
        runner
      );
      assert.strictEqual(suite.status, "failed");
      assert.strictEqual(suite.cases.find((c) => c.name === "TEST-ONE")?.status, "failed");
      assert.strictEqual(suite.cases.find((c) => c.name === "TEST-TWO")?.status, "passed");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("C: probeRuntime reports collection resolution, compatibilityStatus, and shadowing warnings", async () => {
    const { adapter } = createMockAdapter((_cmd, args, _opts, emit) => {
      if (args.includes("--version")) {
        emit.stdout("Welcome to Racket v9.3 [cs].\n");
        emit.exit(0, null);
      } else if (args.includes("-l") && args.includes("mdl/capabilities")) {
        emit.stderr("collection not found");
        emit.exit(1, null);
      } else if (args.some((a) => a.includes("collection-file-path"))) {
        emit.stdout(
          JSON.stringify({
            langMain: "/other/stale-pkg/mdl/lang/main.rkt",
            loader: "/other/stale-pkg/mdl/loader.rkt",
            capabilities: false,
            listener: false,
            debugProtocol: false,
          }) + "\n"
        );
        emit.exit(0, null);
      } else {
        emit.stdout("mdl-ok\n");
        emit.exit(0, null);
      }
    });

    const res = await probeRuntime(
      { racketPath: "/usr/bin/racket", mdlRacketPath: "/configured/mdl-racket" },
      adapter,
      stubResolver
    );
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.capabilities?.resolvedCollectionDir, "/other/stale-pkg/mdl");
    assert.strictEqual(res.capabilities?.resolvedModules?.loader, "/other/stale-pkg/mdl/loader.rkt");
    assert.strictEqual(res.capabilities?.compatibilityStatus, "partial");
    assert.ok(
      res.capabilities?.warnings?.some((w) => w.includes("outside configured mdl.runtime.mdlRacketPath")),
      "Expected collection shadowing warning"
    );
    assert.ok(
      res.capabilities?.warnings?.some((w) => w.includes("raco pkg show mdl")),
      "Expected actionable raco pkg show mdl guidance"
    );
  });

  it("C (isolated real Racket): reproduces stale/incomplete mdl collection without touching user registry", async function () {
    let racketExe: string;
    try {
      racketExe = resolveTrustedExecutable("racket");
    } catch {
      this.skip();
      return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-m70-c-iso-"));
    try {
      const addonDir = path.join(tmpDir, "addon");
      const colRoot = path.join(tmpDir, "stale-col");
      fs.mkdirSync(addonDir, { recursive: true });
      fs.mkdirSync(path.join(colRoot, "mdl", "lang"), { recursive: true });
      fs.writeFileSync(path.join(colRoot, "mdl", "lang", "main.rkt"), "#lang racket/base\n", "utf8");
      fs.writeFileSync(path.join(colRoot, "mdl", "loader.rkt"), "#lang racket/base\n", "utf8");

      const res = await probeRuntime({
        racketPath: racketExe,
        mdlRacketPath: colRoot,
        env: { PLTADDONDIR: addonDir },
      });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.capabilities?.loaderSupported, true);
      assert.strictEqual(res.capabilities?.listenerSupported, false);
      assert.strictEqual(res.capabilities?.debugSupported, false);
      assert.strictEqual(res.capabilities?.compatibilityStatus, "partial");
      assert.strictEqual(
        fs.realpathSync(res.capabilities?.resolvedCollectionDir ?? ""),
        fs.realpathSync(path.join(colRoot, "mdl"))
      );
      assert.ok(
        res.capabilities?.warnings?.some((w) => w.includes("lacks full interactive/debugger support"))
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
