import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "packages", "mdl-test", "dist", "cli.js");
const MDL_RACKET_DIR = process.env.MDL_RACKET_DIR || path.resolve(ROOT, "..", ".worktrees", "mdl-racket-m71");

function benchSuite(count) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `mdl-m72-bench-${count}-`));
  try {
    fs.writeFileSync(
      path.join(tmp, "mdl.project.json"),
      JSON.stringify({ schemaVersion: 1, profile: "mdl-racket", testFramework: "native" }),
      "utf8"
    );
    const lines = ["#lang mdl"];
    for (let i = 0; i < count; i++) {
      lines.push(`<DEFINE T-${i} () <TEST-ASSERT-EQ ${i} ${i}>>`);
      lines.push(`<TEST-REGISTER "test-${i}" ,T-${i}>`);
    }
    const testFile = path.join(tmp, "bench.test.mdl");
    fs.writeFileSync(testFile, lines.join("\n") + "\n", "utf8");

    const tList0 = performance.now();
    const listOut = execFileSync(process.execPath, [CLI, "--list", "--reporter", "json", tmp], {
      encoding: "utf8",
    });
    const staticListMs = Number((performance.now() - tList0).toFixed(2));
    const listJson = JSON.parse(listOut);

    const tRun0 = performance.now();
    const runOut = execFileSync(
      process.execPath,
      [CLI, "--mdl-racket", MDL_RACKET_DIR, "--reporter", "json", tmp],
      { encoding: "utf8" }
    );
    const totalWallMs = Number((performance.now() - tRun0).toFixed(2));
    const runJson = JSON.parse(runOut);
    if (runJson.summary?.passed !== count || runJson.exitCode !== 0) {
      throw new Error(`Benchmark failure for count=${count}: ${runOut}`);
    }
    return {
      tests: count,
      staticDiscovered: listJson.tests.length,
      staticListWallMs: staticListMs,
      cliTotalWallMs: totalWallMs,
      reportedDurationMs: runJson.summary.durationMs,
      avgPerTestMs: Number((totalWallMs / count).toFixed(2)),
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const results = [benchSuite(1), benchSuite(10), benchSuite(50)];
console.log(JSON.stringify({ benchmark: "m7.2-mdl-test-cli", mdlRacketDir: MDL_RACKET_DIR, results }, null, 2));
