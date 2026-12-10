import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { verifyReleaseVersion } from "./verify-release-version.mjs";
import { verifyPackageContents } from "./verify-package-contents.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-rel-guard-"));
try {
  // Build minimal valid fixture workspace
  fs.mkdirSync(path.join(tmp, "packages", "pkg-a"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "dist"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ version: "0.3.1" }), "utf8");
  fs.writeFileSync(
    path.join(tmp, "packages", "pkg-a", "package.json"),
    JSON.stringify({ version: "0.3.1", dependencies: { "@mdl-tools/syntax": "0.3.1" } }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(tmp, "package-lock.json"),
    JSON.stringify({
      version: "0.3.1",
      packages: { "": { version: "0.3.1" }, "packages/pkg-a": { version: "0.3.1" } },
    }),
    "utf8"
  );

  // Valid tag passes
  assert.strictEqual(verifyReleaseVersion({ rootDir: tmp, tag: "v0.3.1" }), "0.3.1");

  // Malformed and leading-zero tags must fail
  for (const badTag of ["0.3.1", "v0.3", "v0.3.1-beta.1", "release-0.3.1", "v01.0.0", "v0.01.0", "v0.1.00", ""]) {
    assert.throws(() => verifyReleaseVersion({ rootDir: tmp, tag: badTag }));
  }

  // Mismatched tag version must fail
  assert.throws(() => verifyReleaseVersion({ rootDir: tmp, tag: "v0.3.2" }));

  // Mismatched package version must fail
  fs.writeFileSync(
    path.join(tmp, "packages", "pkg-a", "package.json"),
    JSON.stringify({ version: "0.3.0" }),
    "utf8"
  );
  assert.throws(() => verifyReleaseVersion({ rootDir: tmp, tag: "v0.3.1" }));

  // Missing release artifacts must fail
  assert.throws(() => verifyPackageContents({ rootDir: tmp, version: "0.3.1" }));

  // Unexpected entry in tgz must fail
  const tarBlock = Buffer.alloc(1024, 0);
  Buffer.from("package/evil.sh").copy(tarBlock, 0);
  Buffer.from("00000000000\0").copy(tarBlock, 124);
  fs.writeFileSync(path.join(tmp, "dist", "mdl-language-0.3.1.vsix"), Buffer.alloc(32, 0));
  fs.writeFileSync(path.join(tmp, "dist", "mdl-tools-lint-0.3.1.tgz"), zlib.gzipSync(tarBlock));
  fs.writeFileSync(
    path.join(tmp, "dist", "mdl-tools-language-server-0.3.1.tgz"),
    zlib.gzipSync(tarBlock)
  );
  fs.writeFileSync(
    path.join(tmp, "dist", "mdl-tools-formatter-0.3.1.tgz"),
    zlib.gzipSync(tarBlock)
  );
  fs.writeFileSync(
    path.join(tmp, "dist", "mdl-tools-test-0.3.1.tgz"),
    zlib.gzipSync(tarBlock)
  );
  fs.writeFileSync(
    path.join(tmp, "dist", "mdl-tools-repl-0.3.1.tgz"),
    zlib.gzipSync(tarBlock)
  );
  fs.writeFileSync(
    path.join(tmp, "dist", "mdl-emacs-0.3.1.tar.gz"),
    zlib.gzipSync(tarBlock)
  );
  assert.throws(() => verifyPackageContents({ rootDir: tmp, version: "0.3.1" }));

  // Minimal valid ZIP builder (STORE, no compression) to test VSIX required-entry guard
  function buildMinimalZip(entryNames) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const name of entryNames) {
      const nameBuf = Buffer.from(name, "utf8");
      const lfh = Buffer.alloc(30 + nameBuf.length);
      lfh.writeUInt32LE(0x04034b50, 0);
      lfh.writeUInt16LE(20, 4);
      lfh.writeUInt16LE(nameBuf.length, 26);
      nameBuf.copy(lfh, 30);
      localParts.push(lfh);

      const cdh = Buffer.alloc(46 + nameBuf.length);
      cdh.writeUInt32LE(0x02014b50, 0);
      cdh.writeUInt16LE(20, 4);
      cdh.writeUInt16LE(20, 6);
      cdh.writeUInt16LE(nameBuf.length, 28);
      cdh.writeUInt32LE(offset, 42);
      nameBuf.copy(cdh, 46);
      centralParts.push(cdh);

      offset += lfh.length;
    }
    const cdBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entryNames.length, 8);
    eocd.writeUInt16LE(entryNames.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, cdBuf, eocd]);
  }

  const vsixWithoutDebugAdapter = buildMinimalZip([
    "extension/package.json",
    "extension/dist/extension.js",
    "extension/dist/server.js",
    "extension/syntaxes/mdl.tmLanguage.json",
    "extension/language-configuration.json",
    "extension/snippets/mdl.code-snippets",
    "extension/schemas/mdl.project.schema.json",
    "extension/data/manual-index.json",
    "extension/LICENSE.txt",
  ]);
  fs.writeFileSync(path.join(tmp, "dist", "mdl-language-0.3.1.vsix"), vsixWithoutDebugAdapter);
  assert.throws(
    () => verifyPackageContents({ rootDir: tmp, version: "0.3.1" }),
    /Missing required entry: extension\/dist\/debugAdapter\.js/
  );

  // Validate repo runtime-compatibility.json against sources.lock.json
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const compat = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "runtime-compatibility.json"), "utf8")
  );
  const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, "sources.lock.json"), "utf8"));
  const hex40 = /^[0-9a-f]{40}$/;
  for (const key of ["readerOracle", "listener", "debugger", "testing"]) {
    assert.ok(
      hex40.test(compat.runtimes?.[key]?.commit ?? ""),
      `Expected 40-hex commit in runtime-compatibility.json for runtimes.${key}`
    );
  }
  assert.strictEqual(
    compat.runtimes.readerOracle.commit,
    lock.sources.mdl_racket.commit,
    "runtime-compatibility.json readerOracle.commit must match sources.lock.json mdl_racket.commit"
  );

  console.log("[test-release-guards] PASS: malformed tags, version mismatches, missing & unexpected artifacts, and runtime-compatibility.json verified");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
