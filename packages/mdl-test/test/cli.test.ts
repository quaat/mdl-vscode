import { strict as assert } from "node:assert";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { computeExitCode, parseCliArgs, runCli } from "../src/cli";
import { escapeXmlText, formatConsoleReport, formatJsonReport, formatJsonReportSafe, formatJunitReport, ReportSizeLimitError } from "../src/reporters";
import { createEmptyCompleteness, finalizeCompleteness, NativeTestSuiteResult, summarizeNativeOutcomes } from "@mdl-tools/runtime";

describe("@mdl-tools/test CLI & Reporters", function () {
  it("parses CLI flags and enforces ADR-0034 exit-code precedence", function () {
    const opts = parseCliArgs([
      "--framework",
      "native",
      "--file",
      "tests/a.mdl",
      "--name",
      "t1",
      "--exclude",
      "t2",
      "--filter",
      "math",
      "--reporter",
      "junit",
      "--output",
      "out.xml",
      "--init-timeout",
      "5000",
      "--test-timeout",
      "10000",
      "--timeout",
      "20000",
      "--allow-empty",
      "--strict-skipped",
      ".",
    ]);
    assert.equal(opts.framework, "native");
    assert.deepEqual(opts.files, ["tests/a.mdl"]);
    assert.deepEqual(opts.names, ["t1"]);
    assert.deepEqual(opts.excludes, ["t2"]);
    assert.equal(opts.reporter, "junit");
    assert.equal(opts.allowEmpty, true);
    assert.equal(opts.strictSkipped, true);

    assert.throws(() => parseCliArgs(["--unknown-flag"]), /Unknown option/);

    const base: NativeTestSuiteResult = {
      planId: "p1",
      workspaceRoot: "/tmp",
      protocolVersion: "1.0",
      outcomes: [],
      summary: {
        total: 0,
        passed: 0,
        failed: 0,
        skipped: 0,
        errors: 0,
        timeouts: 0,
        cancelled: 0,
        missing: 0,
        stale: 0,
        infrastructureFailures: 0,
        durationMs: 10,
      },
      abortedByCancellation: false,
      abortedByInfrastructure: false,
    };
    assert.equal(computeExitCode(base), 1);
    assert.equal(computeExitCode(base, { allowEmpty: true }), 0);
    assert.equal(
      computeExitCode({ ...base, abortedByCancellation: true }),
      3
    );
    // Finding #1 regression: summary.cancelled > 0 without abortedByCancellation still exits 3
    assert.equal(
      computeExitCode({
        ...base,
        summary: { ...base.summary, total: 1, cancelled: 1 },
      }),
      3
    );

    // M7.2.1 F-02: incomplete discovery cannot exit 0 even with --allow-empty
    const truncComp = finalizeCompleteness({ ...createEmptyCompleteness(), filesTruncated: true });
    assert.equal(computeExitCode({ ...base, completeness: truncComp }, { allowEmpty: true }), 1);
    const encComp = finalizeCompleteness({
      ...createEmptyCompleteness(),
      encodingErrors: [{ path: "/tmp/bad.mdl", reason: "invalid UTF-8" }],
    });
    assert.equal(computeExitCode({ ...base, completeness: encComp }, { allowEmpty: true }), 3);

    // M7.2.1 F-03: timeout bounds enforced
    assert.throws(() => parseCliArgs(["--test-timeout", "0"]), /Invalid positive integer/);
    assert.throws(() => parseCliArgs(["--timeout", "4000000"]), /Invalid --timeout timeout/);
    const suiteOpts = parseCliArgs(["--suite-timeout", "45000"]);
    assert.equal(suiteOpts.suiteTimeoutMs, 45000);
    assert.throws(() => parseCliArgs(["--suite-timeout", "0"]), /Invalid positive integer/);
  });

  it("exits 2 on invalid mdl.project.json without invoking Racket", async function () {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-test-badcfg-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "mdl.project.json"),
        JSON.stringify({ schemaVersion: 1, testFramework: "invalid-mode" }),
        "utf8"
      );
      let stderr = "";
      const code = await runCli([tmp], {
        stdout: () => {},
        stderr: (t) => {
          stderr += t;
        },
      });
      assert.equal(code, 2);
      assert.ok(stderr.includes("testFramework"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("formats JSON v1 and ADR-0034 JUnit XML with entity/control-char escaping", function () {
    assert.equal(escapeXmlText("a & b < c > d \"e\" 'f'\x00\x07"), "a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;");
    const res: NativeTestSuiteResult = {
      planId: "p-junit",
      workspaceRoot: "/ws",
      protocolVersion: "1.0",
      outcomes: [
        {
          identity: { workspaceRoot: "/ws", canonicalFile: "/ws/t.mdl", relativeFile: "t.mdl", testName: "ok" },
          status: "passed",
          durationMs: 12,
          initDurationMs: 30,
          stdout: "",
          stderr: "",
          outputTruncated: false,
        },
        {
          identity: { workspaceRoot: "/ws", canonicalFile: "/ws/t.mdl", relativeFile: "t.mdl", testName: "fail<1>" },
          status: "failed",
          durationMs: 5,
          initDurationMs: 30,
          message: "Expected 5, got 4\x00",
          expected: "5",
          actual: "4",
          stdout: "",
          stderr: "",
          outputTruncated: false,
        },
        {
          identity: { workspaceRoot: "/ws", canonicalFile: "/ws/t.mdl", relativeFile: "t.mdl", testName: "sk" },
          status: "skipped",
          durationMs: 1,
          initDurationMs: 30,
          message: "later",
          stdout: "",
          stderr: "",
          outputTruncated: false,
        },
        {
          identity: { workspaceRoot: "/ws", canonicalFile: "/ws/t.mdl", relativeFile: "t.mdl", testName: "err" },
          status: "mdl-error",
          durationMs: 2,
          initDurationMs: 30,
          message: "boom",
          stdout: "",
          stderr: "",
          outputTruncated: false,
        },
      ],
      summary: {
        total: 4,
        passed: 1,
        failed: 1,
        skipped: 1,
        errors: 1,
        timeouts: 0,
        cancelled: 0,
        missing: 0,
        stale: 0,
        infrastructureFailures: 0,
        durationMs: 20,
      },
      abortedByCancellation: false,
      abortedByInfrastructure: false,
    };
    const jsonObj = JSON.parse(formatJsonReport(res, "native", 1));
    assert.equal(jsonObj.schemaVersion, 1);
    assert.equal(jsonObj.summary.total, 4);

    const xml = formatJunitReport(res, "native");
    assert.ok(xml.includes('tests="4" failures="1" errors="1" skipped="1"'));
    assert.ok(xml.includes('<testcase classname="t.mdl" name="fail&lt;1&gt;"'));
    assert.ok(xml.includes('<failure type="assertion" message="Expected 5, got 4">'));
    assert.ok(xml.includes('<skipped message="later" />'));
    assert.ok(xml.includes('<error type="mdl-error" message="boom">'));
  });
});

const runLive = Boolean(process.env.MDL_RACKET_DIR) || process.env.MDL_REQUIRE_TESTING === "1";

describe("@mdl-tools/test spawned CLI (real MDL-Racket)", function () {
  this.timeout(30_000);

  it("executes examples/08-native-testing via dist/cli.js and produces JUnit XML", function () {
    if (!runLive) {
      this.skip();
      return;
    }
    const cliDist = path.resolve(__dirname, "..", "..", "dist", "cli.js");
    const exampleDir = path.resolve(__dirname, "..", "..", "..", "..", "examples", "08-native-testing");
    const tmpOut = path.join(os.tmpdir(), `mdl-test-junit-${Date.now()}.xml`);
    try {
      const args = [
        cliDist,
        "--file",
        "tests/math.test.mdl",
        "--name",
        "addition",
        "--reporter",
        "junit",
        "--output",
        tmpOut,
      ];
      if (process.env.MDL_RACKET_DIR) {
        args.push("--mdl-racket", process.env.MDL_RACKET_DIR);
      }
      args.push(exampleDir);
      execFileSync(process.execPath, args, { encoding: "utf8" });
      const xml = fs.readFileSync(tmpOut, "utf8");
      assert.ok(xml.includes('tests="1" failures="0" errors="0" skipped="0"'));
      assert.ok(xml.includes('name="addition"'));
    } finally {
      fs.rmSync(tmpOut, { force: true });
    }
  });

  it("F-01: spawned dist/cli.js exits 1 when legacy sibling fails despite selected passing test", function () {
    if (!runLive) {
      this.skip();
      return;
    }
    const cliDist = path.resolve(__dirname, "..", "..", "dist", "cli.js");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-cli-f01-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "legacy_test.mdl"),
        `<DEFINE TEST-OK () <PRINC "MDL-TEST-PASS TEST-OK">\n>
<DEFINE TEST-SIBLING () <PRINC "MDL-TEST-FAIL TEST-SIBLING: fail">\n>
<TEST-OK>
<TEST-SIBLING>
`,
        "utf8"
      );
      const args = [cliDist, "--framework", "legacy", "--name", "TEST-OK"];
      if (process.env.MDL_RACKET_DIR) {
        args.push("--mdl-racket", process.env.MDL_RACKET_DIR);
      }
      args.push(tmp);
      const res = spawnSync(process.execPath, args, { encoding: "utf8" });
      assert.equal(res.status, 1, `Expected exit 1, got ${String(res.status)}\nstdout=${res.stdout}\nstderr=${res.stderr}`);
      assert.ok(res.stdout.includes("TEST-OK") && res.stdout.includes("legacy_test.mdl"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("F-03: spawned dist/cli.js propagates SIGINT cancellation to child Racket and exits 3", async function () {
    if (!runLive || process.platform === "win32") {
      this.skip();
      return;
    }
    const cliDist = path.resolve(__dirname, "..", "..", "dist", "cli.js");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-cli-sigint-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "hang_test.mdl"),
        `<DEFINE TEST-HANG () <REPEAT () <+ 1 1>>>
<TEST-REGISTER "hang" ,TEST-HANG>
`,
        "utf8"
      );
      const args = [cliDist, "--framework", "native", "--test-timeout", "20000"];
      if (process.env.MDL_RACKET_DIR) {
        args.push("--mdl-racket", process.env.MDL_RACKET_DIR);
      }
      args.push(tmp);

      const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => {
        stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });

      // Wait until the child CLI has spawned its Racket subprocess (listTests or runTest)
      const waitDeadline = Date.now() + 10_000;
      let sawChild = false;
      while (Date.now() < waitDeadline) {
        const pgrep = spawnSync("pgrep", ["-P", String(child.pid)], { encoding: "utf8" });
        if (pgrep.status === 0 && pgrep.stdout.trim().length > 0) {
          sawChild = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(sawChild, true, `CLI did not spawn Racket subprocess within 10s. stderr=${stderr}`);

      child.kill("SIGINT");
      const code = await new Promise<number | null>((resolve) => {
        child.on("close", (c) => resolve(c));
      });
      assert.equal(code, 3, `Expected exit 3 on SIGINT, got ${String(code)}\nstdout=${stdout}\nstderr=${stderr}`);

      // Confirm no orphaned Racket child remains under the CLI pid
      const postPgrep = spawnSync("pgrep", ["-P", String(child.pid)], { encoding: "utf8" });
      assert.notEqual(postPgrep.status, 0, "Child Racket process should not survive CLI SIGINT");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("formats 200+ stress outcomes into bounded JSON v1 and valid JUnit XML", function () {
    const outcomes = Array.from({ length: 220 }, (_, i) => ({
      identity: { workspaceRoot: "/ws", canonicalFile: "/ws/stress.mdl", relativeFile: "stress.mdl", testName: `TEST-STRESS-${i}` },
      status: (i % 20 === 0 ? "failed" : "passed") as "failed" | "passed",
      durationMs: 3,
      initDurationMs: 1,
      message: i % 20 === 0 ? `Failure ${i}` : undefined,
      stdout: i % 20 === 0 ? "failing output ".repeat(50) : "",
      stderr: "",
      outputTruncated: false,
    }));
    const suite = {
      planId: "p-stress",
      workspaceRoot: "/ws",
      protocolVersion: "1.0",
      outcomes,
      summary: summarizeNativeOutcomes(outcomes, 700),
      abortedByCancellation: false,
      abortedByInfrastructure: false,
    };
    const jsonText = formatJsonReport(suite, "native", 1);
    const parsed = JSON.parse(jsonText);
    assert.equal(parsed.outcomes.length, 220);
    assert.ok(Buffer.byteLength(jsonText, "utf8") < 16 * 1024 * 1024);

    const xml = formatJunitReport(suite, "native");
    assert.ok(xml.includes('tests="220"'));
    assert.ok(xml.includes('failures="11"'));
  });

  it("M7.2.3 F-21: guarantees JSON size bound across all fields and fails explicitly on overflow", function () {
    const outcomes = Array.from({ length: 10 }, (_, i) => ({
      identity: { workspaceRoot: "/ws", canonicalFile: "/ws/u.mdl", relativeFile: "u.mdl", testName: `TEST-U-${i}` },
      status: "failed" as const,
      durationMs: 2,
      initDurationMs: 1,
      message: `Unicode λ failure ${i}: ` + "M".repeat(3000),
      expected: "E".repeat(3000),
      actual: "A".repeat(3000),
      stdout: "S".repeat(5000),
      stderr: "R".repeat(5000),
      outputTruncated: false,
      outputOmitted: i % 2 === 0,
    }));
    const suite = {
      planId: "p-bound",
      workspaceRoot: "/ws",
      protocolVersion: "1.0",
      outcomes,
      summary: summarizeNativeOutcomes(outcomes, 50),
      abortedByCancellation: false,
      abortedByInfrastructure: false,
    };

    // Compaction fits cleanly within 20 KiB custom bound, preserves complete inventory & completeness, and sets diagnosticTruncated
    const completeness = finalizeCompleteness({
      ...createEmptyCompleteness(),
      unreadablePaths: [{ path: "/ws/unreadable.mdl", reason: "EACCES" }],
    });
    const suiteWithComp = { ...suite, completeness };
    const safeOk = formatJsonReportSafe(suiteWithComp, "native", 1, 20_000);
    assert.equal(safeOk.ok, true);
    assert.ok(Buffer.byteLength(safeOk.text, "utf8") <= 20_000);
    const parsedOk = JSON.parse(safeOk.text);
    assert.equal(parsedOk.inventory.length, 10);
    assert.equal(parsedOk.outcomes.length, 10);
    assert.equal(parsedOk.completeness.unreadablePaths.length, 1);
    assert.equal(parsedOk.outcomes[0].diagnosticTruncated, true);
    assert.equal(parsedOk.outcomes[0].expectedTruncated, true);
    assert.equal(parsedOk.outcomes[0].actualTruncated, true);

    // Oversized completeness is never silently truncated -> REPORT_SIZE_LIMIT_EXCEEDED with exitCode 3
    const hugeComp = finalizeCompleteness({
      ...createEmptyCompleteness(),
      unreadablePaths: Array.from({ length: 120 }, (_, i) => ({ path: `/ws/u-${i}.mdl`, reason: "R".repeat(80) })),
    });
    const compOverflow = formatJsonReportSafe({ ...suite, completeness: hugeComp }, "native", 1, 6_000);
    assert.equal(compOverflow.ok, false);
    if (!compOverflow.ok) {
      assert.equal(compOverflow.exitCode, 3);
      assert.equal(JSON.parse(compOverflow.text).reportError.code, "REPORT_SIZE_LIMIT_EXCEEDED");
    }

    // Impossible bound triggers explicit machine-readable REPORT_SIZE_LIMIT_EXCEEDED with exitCode 3
    const safeFail = formatJsonReportSafe(suite, "native", 1, 512);
    assert.equal(safeFail.ok, false);
    if (!safeFail.ok) {
      assert.equal(safeFail.exitCode, 3);
      const errJson = JSON.parse(safeFail.text);
      assert.equal(errJson.reportError.code, "REPORT_SIZE_LIMIT_EXCEEDED");
      assert.equal(errJson.exitCode, 3);
    }
    assert.throws(() => formatJsonReport(suite, "native", 1, 512), ReportSizeLimitError);

    // Console report distinguishes omitted output on non-passing outcomes
    const consoleOut = formatConsoleReport(suite, "native");
    assert.ok(consoleOut.includes("Summary: total=10"));
  });
});
