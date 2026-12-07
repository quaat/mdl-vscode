import assert from "node:assert";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateProvenance } from "./generate-provenance.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-prov-test-"));
try {
  const distDir = path.join(tmp, "dist");
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ version: "0.5.1" }), "utf8");
  fs.writeFileSync(path.join(tmp, "sources.lock.json"), JSON.stringify({ sources: {} }), "utf8");

  const expected = [
    "mdl-language-0.5.1.vsix",
    "mdl-tools-lint-0.5.1.tgz",
    "mdl-tools-language-server-0.5.1.tgz",
    "mdl-tools-formatter-0.5.1.tgz",
  ];

  // 1. Reject missing expected artifact
  fs.writeFileSync(path.join(distDir, expected[0]), "vsix-bytes", "utf8");
  assert.throws(
    () => generateProvenance({ rootDir: tmp, distDir }),
    /Missing expected release artifact/
  );

  // 2. Complete inventory succeeds with schemaVersion, workflowRun, toolchains, and exact digests
  for (const name of expected) {
    fs.writeFileSync(path.join(distDir, name), `content:${name}`, "utf8");
  }
  const prov = generateProvenance({
    rootDir: tmp,
    distDir,
    env: {
      GITHUB_REF_NAME: "v0.5.1",
      GITHUB_SHA: "f449e10130dadf6a0645ed478e80487d9edd0d12",
      GITHUB_REPOSITORY: "quaat/mdl-vscode",
      GITHUB_RUN_ID: "47569733306",
      GITHUB_RUN_ATTEMPT: "1",
    },
  });
  assert.strictEqual(prov.schemaVersion, 1);
  assert.strictEqual(prov.version, "0.5.1");
  assert.strictEqual(prov.tag, "v0.5.1");
  assert.strictEqual(prov.workflowRun?.id, "47569733306");
  assert.strictEqual(prov.toolchains.node, process.version);
  for (const name of expected) {
    const raw = `content:${name}`;
    assert.strictEqual(
      prov.artifacts[name].sha256,
      crypto.createHash("sha256").update(raw).digest("hex")
    );
    assert.strictEqual(prov.artifacts[name].bytes, Buffer.byteLength(raw));
  }
  console.log("[test-provenance] PASS: schemaVersion, inventory validation, and digests verified");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
