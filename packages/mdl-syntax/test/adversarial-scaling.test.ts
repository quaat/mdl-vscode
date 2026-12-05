import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import * as path from "node:path";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");

describe("Adversarial Scaling & Hard Ceilings (isolated process)", () => {
  it("scales linearly on repeated periods, unmatched closers, long qualified atoms, and capped diagnostics", function () {
    this.timeout(20_000);
    const worker = path.join(REPO_ROOT, "scripts", "run-adversarial.mjs");
    const out = execFileSync(process.execPath, ["--expose-gc", worker], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 15_000,
    });
    const report = JSON.parse(out.trim());
    assert.ok(report.repeatedPeriods.timings[320000] < 1000);
    assert.ok(report.nestedOpenIncompatibleClose.timings[320000] < 1000);
    assert.ok(report.longQualifiedAtom.timings[320000] < 1000);
    assert.ok(report.manyDiagnostics.timings[320000] < 1000);
  });
});
