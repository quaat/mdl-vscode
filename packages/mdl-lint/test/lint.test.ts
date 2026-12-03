import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { analyzeDocument, DEFAULT_ANALYSIS_CONFIG } from "@mdl-tools/analysis";
import { LintReport, runCli } from "../src/cli";

describe("@mdl-tools/lint CLI and Editor Parity (M2D)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-lint-test-"));

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("supports text, json, sarif formats and documented exit codes (0, 1, 2)", () => {
    const okFile = path.join(tmpDir, "ok.mdl");
    const errFile = path.join(tmpDir, "err.mdl");
    fs.writeFileSync(okFile, "<DEFINE FOO (X) #DECL ((X) FIX) <+ .X 1>>\n", "utf8");
    fs.writeFileSync(errFile, "<NTH>\n", "utf8");

    const passRes = runCli(["--format", "json", okFile]);
    assert.strictEqual(passRes.exitCode, 0);

    const failRes = runCli(["--format", "json", errFile]);
    assert.strictEqual(failRes.exitCode, 1);
    const parsed = JSON.parse(failRes.stdout) as LintReport;
    assert.strictEqual(parsed.summary.error, 1);

    const sarifRes = runCli(["--format", "sarif", errFile]);
    assert.strictEqual(sarifRes.exitCode, 1);
    const sarif = JSON.parse(sarifRes.stdout);
    assert.strictEqual(sarif.version, "2.1.0");
    assert.strictEqual(sarif.runs[0].results[0].ruleId, "MDL-SEM-004");

    const badArg = runCli(["--format", "xml", okFile]);
    assert.strictEqual(badArg.exitCode, 2);
  });

  it("refuses symlinks and rejects invalid JSON config without executing", () => {
    const realFile = path.join(tmpDir, "real.mdl");
    const linkFile = path.join(tmpDir, "link.mdl");
    fs.writeFileSync(realFile, "<NTH>\n", "utf8");
    fs.symlinkSync(realFile, linkFile);

    const res = runCli(["--format", "json", linkFile]);
    assert.strictEqual(res.exitCode, 0);
    const report = JSON.parse(res.stdout) as LintReport;
    assert.strictEqual(report.summary.files, 0);

    const badCfg = path.join(tmpDir, "bad.json");
    fs.writeFileSync(badCfg, '{"profile": "unknown"}', "utf8");
    const cfgRes = runCli(["--config", badCfg, realFile]);
    assert.strictEqual(cfgRes.exitCode, 2);

    // Pre-read size check emits MDL-LIM-001 cleanly without OOM
    const bigFile = path.join(tmpDir, "big.mdl");
    fs.writeFileSync(bigFile, "<+ 1 2>\n".repeat(300), "utf8");
    const smallCfg = path.join(tmpDir, "small-max.json");
    fs.writeFileSync(smallCfg, JSON.stringify({ maxFileSize: 1024 }), "utf8");
    const bigRes = runCli(["--config", smallCfg, "--format", "json", bigFile]);
    assert.strictEqual(bigRes.exitCode, 0);
    const bigReport = JSON.parse(bigRes.stdout) as LintReport;
    assert.strictEqual(bigReport.results[0].diagnostics[0].code, "MDL-LIM-001");
  });

  it("editor/CLI parity: produces identical diagnostics, ranges, severities, and certainties as analyzeDocument", () => {
    const parityFile = path.join(tmpDir, "parity.mdl");
    const content = '<DEFINE FOO (X X) <+ .X 1>>\n<NTH>\n!"a\n..Y\n';
    fs.writeFileSync(parityFile, content, "utf8");

    const cfgFile = path.join(tmpDir, "cfg.json");
    fs.writeFileSync(
      cfgFile,
      JSON.stringify({
        profile: "mdl-racket",
        rules: { "MDL-SEM-004": "warning" },
        styleRules: { "MDL-STY-001": "info" },
      }),
      "utf8"
    );

    const cliRes = runCli(["--config", cfgFile, "--format", "json", "--fail-on", "none", parityFile]);
    assert.strictEqual(cliRes.exitCode, 0);
    const cliReport = JSON.parse(cliRes.stdout) as LintReport;
    const cliDiags = cliReport.results[0].diagnostics.map((d) => ({
      code: d.code,
      message: d.message,
      start: d.start,
      end: d.end,
      severity: d.severity,
      certainty: d.certainty,
    }));

    const editorAnalysis = analyzeDocument(content, {
      ...DEFAULT_ANALYSIS_CONFIG,
      profile: "mdl-racket",
      rules: { "MDL-SEM-004": "warning" },
      styleRules: { "MDL-STY-001": "info" },
    });
    const editorDiags = [...editorAnalysis.diagnostics]
      .sort((a, b) => a.start - b.start || a.end - b.end || a.code.localeCompare(b.code))
      .map((d) => ({
        code: d.code,
        message: d.message,
        start: d.start,
        end: d.end,
        severity: d.severity,
        certainty: d.certainty,
      }));

    assert.deepStrictEqual(cliDiags, editorDiags);
  });
});
