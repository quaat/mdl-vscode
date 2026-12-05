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
  assert.throws(() => verifyPackageContents({ rootDir: tmp, version: "0.3.1" }));

  console.log("[test-release-guards] PASS: malformed tags, version mismatches, missing & unexpected artifacts rejected");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
