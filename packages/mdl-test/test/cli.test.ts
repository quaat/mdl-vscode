import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { computeExitCode, parseCliArgs, runCli } from "../src/cli";
import { escapeXmlText, formatJsonReport, formatJunitReport } from "../src/reporters";
import { NativeTestSuiteResult } from "@mdl-tools/runtime";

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
});
