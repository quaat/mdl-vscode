import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runCli, CliIo } from "../src/cli";

function captureIo(stdinText = ""): {
  io: CliIo;
  getStdout: () => string;
  getStderr: () => string;
} {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (t) => {
        out += t;
      },
      stderr: (t) => {
        err += t;
      },
      readStdin: async (maxBytes) => {
        const buf = Buffer.from(stdinText, "utf8");
        if (buf.length > maxBytes) {
          throw new Error(`Stdin exceeds max-file-size (${maxBytes} bytes)`);
        }
        return buf;
      },
    },
    getStdout: () => out,
    getStderr: () => err,
  };
}

describe("mdl-fmt CLI (M4)", () => {
  it("supports --version, --help, and usage errors (exit 2)", async () => {
    const cap1 = captureIo();
    assert.strictEqual(await runCli(["--version"], cap1.io), 0);
    assert.match(cap1.getStdout().trim(), /^\d+\.\d+\.\d+/);

    const cap2 = captureIo();
    assert.strictEqual(await runCli(["--help"], cap2.io), 0);
    assert.ok(cap2.getStdout().includes("mdl-fmt"));

    const cap3 = captureIo();
    assert.strictEqual(await runCli(["--write", "--check", "a.mdl"], cap3.io), 2);

    const cap4 = captureIo();
    assert.strictEqual(await runCli([], cap4.io), 2);
  });

  it("supports --check, --diff, and atomic --write preserving permissions", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-fmt-cli-"));
    try {
      const file = path.join(tmpDir, "sample.mdl");
      fs.writeFileSync(file, "<DEFINE F (X)\n<+ .X 1>>\n", { mode: 0o640 });
      fs.chmodSync(file, 0o640);

      // --check returns 1
      const c1 = captureIo();
      assert.strictEqual(await runCli(["--check", file], c1.io), 1);
      assert.ok(c1.getStdout().includes("would format"));

      // --diff prints unified diff without modifying file
      const c2 = captureIo();
      assert.strictEqual(await runCli(["--diff", file], c2.io), 0);
      assert.ok(c2.getStdout().includes("-<+ .X 1>>"));
      assert.ok(c2.getStdout().includes("+  <+ .X 1>>"));
      assert.strictEqual(fs.readFileSync(file, "utf8"), "<DEFINE F (X)\n<+ .X 1>>\n");

      // --write atomically updates file and preserves mode
      const c3 = captureIo();
      assert.strictEqual(await runCli(["--write", file], c3.io), 0);
      assert.strictEqual(fs.readFileSync(file, "utf8"), "<DEFINE F (X)\n  <+ .X 1>>\n");
      const modeAfter = fs.statSync(file).mode & 0o777;
      if (process.platform !== "win32") {
        assert.strictEqual(modeAfter, 0o640);
      }
      assert.deepStrictEqual(fs.readdirSync(tmpDir), ["sample.mdl"]);

      // --check now returns 0
      const c4 = captureIo();
      assert.strictEqual(await runCli(["--check", file], c4.io), 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports --stdin, --stdin --check, and --strict abstention", async () => {
    const c1 = captureIo("<DEFINE A ()\n1>\n");
    assert.strictEqual(await runCli(["--stdin"], c1.io), 0);
    assert.strictEqual(c1.getStdout(), "<DEFINE A ()\n  1>\n");

    const c2 = captureIo("<DEFINE A ()\n1>\n");
    assert.strictEqual(await runCli(["--stdin", "--check"], c2.io), 1);

    const c3 = captureIo("<DEFINE A ()\n  1>\n");
    assert.strictEqual(await runCli(["--stdin", "--check"], c3.io), 0);

    const c4 = captureIo("<DEFINE A ()\n");
    assert.strictEqual(await runCli(["--stdin", "--strict"], c4.io), 1);
  });

  it("discovers mdl.project.json and skips symlinks", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-fmt-proj-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "mdl.project.json"),
        JSON.stringify({
          schemaVersion: 1,
          include: ["src/**/*.mdl"],
          exclude: ["**/ignored/**"],
        })
      );
      fs.mkdirSync(path.join(tmpDir, "src", "ignored"), { recursive: true });
      const goodFile = path.join(tmpDir, "src", "good.mdl");
      const ignoredFile = path.join(tmpDir, "src", "ignored", "skip.mdl");
      fs.writeFileSync(goodFile, "<DEFINE G ()\n1>\n");
      fs.writeFileSync(ignoredFile, "<DEFINE I ()\n1>\n");

      const linkPath = path.join(tmpDir, "src", "link.mdl");
      try {
        fs.symlinkSync(goodFile, linkPath);
      } catch {
        // Symlink creation may require privileges on Windows
      }

      const c1 = captureIo();
      const code = await runCli(["--project", path.join(tmpDir, "mdl.project.json"), "--write", path.join(tmpDir, "src")], c1.io);
      assert.strictEqual(code, 0);
      assert.strictEqual(fs.readFileSync(goodFile, "utf8"), "<DEFINE G ()\n  1>\n");
      assert.strictEqual(fs.readFileSync(ignoredFile, "utf8"), "<DEFINE I ()\n1>\n");

      // --strict fails when a symlink is skipped
      const cStrict = captureIo();
      const strictCode = await runCli(["--project", path.join(tmpDir, "mdl.project.json"), "--check", "--strict", tmpDir], cStrict.io);
      if (fs.existsSync(linkPath)) {
        assert.strictEqual(strictCode, 1);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserves UTF-8 BOM byte-for-byte in --stdin and --write", async () => {
    const bomInput = "\uFEFF<DEFINE BOM ()\r\n1>\r\n";
    const cStdin = captureIo(bomInput);
    assert.strictEqual(await runCli(["--stdin", "--no-project"], cStdin.io), 0);
    assert.strictEqual(cStdin.getStdout(), "\uFEFF<DEFINE BOM ()\r\n  1>\r\n");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-fmt-bom-"));
    try {
      const f = path.join(tmpDir, "bom.mdl");
      fs.writeFileSync(f, Buffer.from(bomInput, "utf8"));
      const cWrite = captureIo();
      assert.strictEqual(await runCli(["--no-project", "--write", f], cWrite.io), 0);
      const outBytes = fs.readFileSync(f);
      assert.strictEqual(outBytes[0], 0xef);
      assert.strictEqual(outBytes[1], 0xbb);
      assert.strictEqual(outBytes[2], 0xbf);
      assert.strictEqual(outBytes.toString("utf8"), "\uFEFF<DEFINE BOM ()\r\n  1>\r\n");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs bundled dist/cli.js directly and returns exit 3 on missing path", () => {
    const cliDist = path.resolve(__dirname, "../../dist/cli.js");
    const verOut = execFileSync(process.execPath, [cliDist, "--version"], { encoding: "utf8" });
    assert.match(verOut.trim(), /^\d+\.\d+\.\d+/);

    let exitCode = 0;
    try {
      execFileSync(process.execPath, [cliDist, "/nonexistent/path/does-not-exist.mdl"], { stdio: "pipe" });
    } catch (err) {
      exitCode = (err as { status?: number }).status ?? 1;
    }
    assert.strictEqual(exitCode, 3);
  });
});
