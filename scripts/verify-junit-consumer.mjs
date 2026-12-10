import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const { formatJunitReport } = require(path.join(ROOT, "packages", "mdl-test", "out", "src", "reporters.js"));
const { summarizeNativeOutcomes } = require(path.join(ROOT, "packages", "mdl-runtime", "out", "src", "index.js"));

function verifyXmlWithPythonConsumer(xml, expectedCounts) {
  const pyScript = `
import json, re, sys
import xml.etree.ElementTree as ET

xml_text = sys.stdin.buffer.read().decode("utf-8")
root = ET.fromstring(xml_text)
assert root.tag == "testsuites", f"Expected testsuites root, got {root.tag}"
suites = root.findall("testsuite")
assert len(suites) == 1, f"Expected 1 testsuite, got {len(suites)}"
ts = suites[0]

for el in (root, ts):
    assert re.match(r"^\\d+\\.\\d{3}$", el.attrib["time"]), f"Bad time attr: {el.attrib['time']}"

cases = ts.findall("testcase")
failures = sum(len(c.findall("failure")) for c in cases)
errors = sum(len(c.findall("error")) for c in cases)
skipped = sum(len(c.findall("skipped")) for c in cases)

summary = {
    "root_tests": int(root.attrib["tests"]),
    "root_failures": int(root.attrib["failures"]),
    "root_errors": int(root.attrib["errors"]),
    "root_skipped": int(root.attrib["skipped"]),
    "ts_tests": int(ts.attrib["tests"]),
    "ts_failures": int(ts.attrib["failures"]),
    "ts_errors": int(ts.attrib["errors"]),
    "ts_skipped": int(ts.attrib["skipped"]),
    "case_count": len(cases),
    "failures_elems": failures,
    "errors_elems": errors,
    "skipped_elems": skipped,
    "cases": [
        {
            "classname": c.attrib["classname"],
            "name": c.attrib["name"],
            "time": c.attrib["time"],
            "sysout": c.findtext("system-out"),
            "syserr": c.findtext("system-err"),
        }
        for c in cases
    ],
}
print(json.dumps(summary))
`;

  const out = execFileSync("python3", ["-c", pyScript], {
    input: xml,
    encoding: "utf8",
    env: { ...process.env, PYTHONUTF8: "1" },
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.root_tests, expectedCounts.tests);
  assert.equal(parsed.ts_tests, expectedCounts.tests);
  assert.equal(parsed.case_count, expectedCounts.tests);
  assert.equal(parsed.root_failures, expectedCounts.failures);
  assert.equal(parsed.ts_failures, expectedCounts.failures);
  assert.equal(parsed.failures_elems, expectedCounts.failures);
  assert.equal(parsed.root_errors, expectedCounts.errors);
  assert.equal(parsed.ts_errors, expectedCounts.errors);
  assert.equal(parsed.errors_elems, expectedCounts.errors);
  assert.equal(parsed.root_skipped, expectedCounts.skipped);
  assert.equal(parsed.ts_skipped, expectedCounts.skipped);
  assert.equal(parsed.skipped_elems, expectedCounts.skipped);
  return parsed;
}

// 1. Comprehensive suite covering passing (with output), failed, error, missing, cancelled,
//    timeout, skipped, Unicode, control chars, XML escaping, and duplicate names across files.
const outcomes = [
  {
    identity: { workspaceRoot: "/ws", canonicalFile: "/ws/a.mdl", relativeFile: "a.mdl", testName: "same-name" },
    status: "passed",
    durationMs: 125,
    initDurationMs: 10,
    stdout: "passing-stdout λ 日本語\n",
    stderr: "passing-stderr\n",
    outputTruncated: false,
  },
  {
    identity: { workspaceRoot: "/ws", canonicalFile: "/ws/b.mdl", relativeFile: "b.mdl", testName: "same-name" },
    status: "passed",
    durationMs: 5,
    initDurationMs: 10,
    stdout: "",
    stderr: "",
    outputTruncated: false,
  },
  {
    identity: { workspaceRoot: "/ws", canonicalFile: "/ws/a.mdl", relativeFile: "a.mdl", testName: 'attr&<"esc\'>' },
    status: "failed",
    durationMs: 12,
    initDurationMs: 10,
    message: "bad\x00\x01\x07\x0b\x0c\x1f value <expected> & \"actual\"",
    expected: "1",
    actual: "2",
    stdout: "fail-out\x00",
    stderr: "fail-err\x07",
    outputTruncated: false,
  },
  {
    identity: { workspaceRoot: "/ws", canonicalFile: "/ws/a.mdl", relativeFile: "a.mdl", testName: "err-test" },
    status: "mdl-error",
    durationMs: 3,
    initDurationMs: 10,
    message: "UNBOUND-VARIABLE",
    stdout: "",
    stderr: "stack",
    outputTruncated: false,
  },
  {
    identity: { workspaceRoot: "/ws", canonicalFile: "/ws/a.mdl", relativeFile: "a.mdl", testName: "missing-test" },
    status: "missing",
    durationMs: 0,
    initDurationMs: 0,
    message: "Not registered",
    stdout: "",
    stderr: "",
    outputTruncated: false,
  },
  {
    identity: { workspaceRoot: "/ws", canonicalFile: "/ws/a.mdl", relativeFile: "a.mdl", testName: "cancel-test" },
    status: "cancelled",
    durationMs: 50,
    initDurationMs: 10,
    message: "Cancelled",
    stdout: "",
    stderr: "",
    outputTruncated: false,
  },
  {
    identity: { workspaceRoot: "/ws", canonicalFile: "/ws/a.mdl", relativeFile: "a.mdl", testName: "timeout-test" },
    status: "timeout",
    durationMs: 1000,
    initDurationMs: 10,
    message: "Timed out",
    stdout: "",
    stderr: "",
    outputTruncated: false,
  },
  {
    identity: { workspaceRoot: "/ws", canonicalFile: "/ws/a.mdl", relativeFile: "a.mdl", testName: "skip-test" },
    status: "skipped",
    durationMs: 1,
    initDurationMs: 10,
    message: "Skipped later",
    stdout: "",
    stderr: "",
    outputTruncated: false,
  },
];

const suite1 = {
  planId: "p-junit-full",
  workspaceRoot: "/ws",
  protocolVersion: "1.0",
  outcomes,
  summary: summarizeNativeOutcomes(outcomes, 1234),
  abortedByCancellation: true,
  abortedByInfrastructure: false,
};

const xml1 = formatJunitReport(suite1, "native");
const parsed1 = verifyXmlWithPythonConsumer(xml1, { tests: 8, failures: 1, errors: 4, skipped: 1 });
assert.equal(parsed1.cases[0].classname, "a.mdl");
assert.equal(parsed1.cases[1].classname, "b.mdl");
assert.equal(parsed1.cases[0].time, "0.125");
assert.equal(parsed1.cases[0].sysout, "passing-stdout λ 日本語\n");
assert.equal(parsed1.cases[0].syserr, "passing-stderr\n");
assert.equal(parsed1.cases[2].name, 'attr&<"esc\'>');
assert.equal(parsed1.cases[2].sysout, "fail-out");

// 2. Empty suite
const emptySuite = {
  planId: "p-junit-empty",
  workspaceRoot: "/ws",
  protocolVersion: "1.0",
  outcomes: [],
  summary: summarizeNativeOutcomes([], 0),
  abortedByCancellation: false,
  abortedByInfrastructure: false,
};
verifyXmlWithPythonConsumer(formatJunitReport(emptySuite, "native"), { tests: 0, failures: 0, errors: 0, skipped: 0 });

// 3. Suite-level infrastructure failure
const infraOutcomes = [
  {
    identity: { workspaceRoot: "/ws", canonicalFile: "/ws", relativeFile: ".", testName: "<runtime-probe>" },
    status: "infrastructure-failure",
    durationMs: 0,
    initDurationMs: 0,
    message: "Racket missing",
    stdout: "",
    stderr: "ENOENT",
    outputTruncated: false,
  },
];
const infraSuite = {
  planId: "p-junit-infra",
  workspaceRoot: "/ws",
  protocolVersion: "1.0",
  outcomes: infraOutcomes,
  summary: summarizeNativeOutcomes(infraOutcomes, 5),
  abortedByCancellation: false,
  abortedByInfrastructure: true,
};
verifyXmlWithPythonConsumer(formatJunitReport(infraSuite, "native"), { tests: 1, failures: 0, errors: 1, skipped: 0 });

// 4. Stress suite (220 cases with large failing output + special characters)
const stressOutcomes = Array.from({ length: 220 }, (_, i) => ({
  identity: { workspaceRoot: "/ws", canonicalFile: "/ws/stress.mdl", relativeFile: "stress.mdl", testName: `STRESS-${i}&<>` },
  status: i % 20 === 0 ? "failed" : "passed",
  durationMs: 2,
  initDurationMs: 1,
  message: i % 20 === 0 ? `Assertion failure #${i}` : undefined,
  stdout: i % 20 === 0 ? "out-chunk ".repeat(200) : "",
  stderr: "",
  outputTruncated: false,
}));
const stressSuite = {
  planId: "p-junit-stress",
  workspaceRoot: "/ws",
  protocolVersion: "1.0",
  outcomes: stressOutcomes,
  summary: summarizeNativeOutcomes(stressOutcomes, 550),
  abortedByCancellation: false,
  abortedByInfrastructure: false,
};
verifyXmlWithPythonConsumer(formatJunitReport(stressSuite, "native"), { tests: 220, failures: 11, errors: 0, skipped: 0 });

console.log("[verify-junit-consumer] PASS: 4 suites (236 cases/scenarios) parsed and validated by Python XML 1.0 ElementTree consumer");
