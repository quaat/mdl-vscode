import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { analyzeDocument, DEFAULT_ANALYSIS_CONFIG } from "@mdl-tools/analysis";
import { LintReport, runCli } from "../src/cli";

describe("@mdl-tools/lint CLI and Editor Parity (M2D / M2.1)", () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mdl-lint-test-")));

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("supports text, json, sarif formats, --version from package.json, and documented exit codes (0, 1, 2)", () => {
    const okFile = path.join(tmpDir, "ok.mdl");
    const errFile = path.join(tmpDir, "err.mdl");
    fs.writeFileSync(okFile, "<DEFINE FOO (X) #DECL ((X) FIX) <+ .X 1>>\n", "utf8");
    fs.writeFileSync(errFile, "<DEFINE FOO 123 1>\n", "utf8");

    const verRes = runCli(["--version"]);
    assert.strictEqual(verRes.exitCode, 0);
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, "..", "..", "package.json"), "utf8")
    );
    assert.strictEqual(verRes.stdout.trim(), pkg.version);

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
    assert.ok(Array.isArray(sarif.runs[0].tool.driver.rules) && sarif.runs[0].tool.driver.rules.length >= 15);
    assert.strictEqual(sarif.runs[0].results[0].ruleId, "MDL-SEM-001");
    assert.ok(!sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri.includes("\\"));

    const badArg = runCli(["--format", "xml", okFile]);
    assert.strictEqual(badArg.exitCode, 2);
  });

  it("enforces --strict, --allow-empty, --max-file-size, --quiet, and invalid UTF-8 handling", () => {
    const emptyDir = path.join(tmpDir, "empty-dir");
    fs.mkdirSync(emptyDir, { recursive: true });
    assert.strictEqual(runCli([emptyDir]).exitCode, 2);
    assert.strictEqual(runCli(["--allow-empty", "--format", "json", emptyDir]).exitCode, 0);

    const realFile = path.join(tmpDir, "real.mdl");
    const linkFile = path.join(tmpDir, "link.mdl");
    fs.writeFileSync(realFile, "<NTH>\n", "utf8");
    fs.symlinkSync(realFile, linkFile);

    // Symlink skipped: without --strict and with --allow-empty -> 0; with --strict -> 2
    const nonStrict = runCli(["--allow-empty", "--format", "json", linkFile]);
    assert.strictEqual(nonStrict.exitCode, 0);
    const strictLink = runCli(["--strict", "--allow-empty", "--format", "json", linkFile]);
    assert.strictEqual(strictLink.exitCode, 2);

    // --max-file-size with --strict -> exit 2
    const bigFile = path.join(tmpDir, "big.mdl");
    fs.writeFileSync(bigFile, "<+ 1 2>\n".repeat(300), "utf8");
    const bigRes = runCli(["--max-file-size", "1024", "--format", "json", bigFile]);
    assert.strictEqual(bigRes.exitCode, 0);
    const bigStrict = runCli(["--strict", "--max-file-size", "1024", "--format", "json", bigFile]);
    assert.strictEqual(bigStrict.exitCode, 2);

    // --quiet suppresses warnings/info in text mode
    const warnFile = path.join(tmpDir, "warn.mdl");
    fs.writeFileSync(warnFile, "<NTH>\n", "utf8");
    const noisyText = runCli([warnFile]);
    assert.ok(noisyText.stdout.includes("MDL-SEM-004"));
    const quietText = runCli(["--quiet", warnFile]);
    assert.strictEqual(quietText.stdout, "");

    // Invalid UTF-8 triggers exit 2
    const badUtf8 = path.join(tmpDir, "bad-utf8.mdl");
    fs.writeFileSync(badUtf8, Buffer.from([0xff, 0xfe, 0x00]));
    assert.strictEqual(runCli([badUtf8]).exitCode, 2);

    // Invalid JSON config rejected
    const badCfg = path.join(tmpDir, "bad.json");
    fs.writeFileSync(badCfg, '{"profile": "unknown"}', "utf8");
    assert.strictEqual(runCli(["--config", badCfg, realFile]).exitCode, 2);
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

  it("auto-discovers mdl.project.json, enforces project include/exclude/profile, and respects CLI overrides", () => {
    const projDir = path.join(tmpDir, "proj-auto");
    fs.mkdirSync(path.join(projDir, "ignored"), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, "mdl.project.json"),
      JSON.stringify({
        schemaVersion: 1,
        profile: "mdl-racket",
        exclude: ["ignored/**"],
      }),
      "utf8"
    );
    fs.writeFileSync(path.join(projDir, "ok.mdl"), '!"a\n', "utf8");
    fs.writeFileSync(path.join(projDir, "ignored", "skip.mdl"), "<DEFINE BAD (X X) 1>\n", "utf8");

    const autoRes = runCli(["--format", "json", "--fail-on", "none", projDir]);
    assert.strictEqual(autoRes.exitCode, 0);
    const autoReport = JSON.parse(autoRes.stdout) as LintReport;
    assert.strictEqual(autoReport.profile, "mdl-racket");
    assert.strictEqual(autoReport.summary.files, 1);
    assert.ok(autoReport.results[0].diagnostics.some((d) => d.code === "MDL-CMP-002"));

    // CLI --profile overrides mdl.project.json
    const overrideRes = runCli([
      "--profile",
      "historical",
      "--format",
      "json",
      "--fail-on",
      "none",
      projDir,
    ]);
    assert.strictEqual(overrideRes.exitCode, 0);
    const overrideReport = JSON.parse(overrideRes.stdout) as LintReport;
    assert.strictEqual(overrideReport.profile, "historical");
    assert.strictEqual(overrideReport.results[0].diagnostics.some((d) => d.code === "MDL-CMP-002"), false);

    // Invalid mdl.project.json fails with exit 2
    const badProj = path.join(tmpDir, "proj-bad");
    fs.mkdirSync(badProj, { recursive: true });
    fs.writeFileSync(path.join(badProj, "mdl.project.json"), JSON.stringify({ schemaVersion: 99 }), "utf8");
    fs.writeFileSync(path.join(badProj, "a.mdl"), "<+ 1 2>\n", "utf8");
    assert.strictEqual(runCli([badProj]).exitCode, 2);

    // M31-REV-02 & M31-REV-11: parent-dir symlink blocked and oversized glob returns exit 2
    const symParentWs = path.join(tmpDir, "sym-parent-ws");
    const symOutside = path.join(tmpDir, "sym-outside");
    fs.mkdirSync(symParentWs, { recursive: true });
    fs.mkdirSync(symOutside, { recursive: true });
    fs.writeFileSync(path.join(symOutside, "leak.mdl"), "<NTH>\n", "utf8");
    fs.symlinkSync(symOutside, path.join(symParentWs, "link"));
    const leakRes = runCli(["--no-project", path.join(symParentWs, "link", "leak.mdl")]);
    assert.strictEqual(leakRes.exitCode, 2);

    const badGlobRes = runCli(["--no-project", "--include", "a".repeat(513), projDir]);
    assert.strictEqual(badGlobRes.exitCode, 2);
  });
});
