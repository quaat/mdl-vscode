import assert from "node:assert";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { publishRelease } from "./lib/publish-release.mjs";

function makeFixtureDist(tmp, version = "0.5.1", commit = "a".repeat(40)) {
  const distDir = path.join(tmp, "dist");
  fs.mkdirSync(distDir, { recursive: true });
  const names = [
    `mdl-language-${version}.vsix`,
    `mdl-tools-lint-${version}.tgz`,
    `mdl-tools-language-server-${version}.tgz`,
    `mdl-tools-formatter-${version}.tgz`,
    `mdl-tools-test-${version}.tgz`,
  ];
  const sums = [];
  const digests = new Map();
  for (const name of names) {
    const body = `artifact:${name}:${version}`;
    const full = path.join(distDir, name);
    fs.writeFileSync(full, body, "utf8");
    const h = crypto.createHash("sha256").update(body).digest("hex");
    sums.push(`${h}  ${name}`);
    digests.set(name, `sha256:${h}`);
  }
  const provBody = JSON.stringify({ schemaVersion: 1, version, tag: `v${version}`, commit }, null, 2);
  fs.writeFileSync(path.join(distDir, "PROVENANCE.json"), provBody, "utf8");
  digests.set("PROVENANCE.json", `sha256:${crypto.createHash("sha256").update(provBody).digest("hex")}`);
  const sumsBody = sums.join("\n") + "\n";
  fs.writeFileSync(path.join(distDir, "SHA256SUMS"), sumsBody, "utf8");
  digests.set("SHA256SUMS", `sha256:${crypto.createHash("sha256").update(sumsBody).digest("hex")}`);
  return { distDir, digests, commit, names: [...names, "SHA256SUMS", "PROVENANCE.json"] };
}

function makeAssetList(digests, names) {
  return names.map((name) => ({ name, digest: digests.get(name) }));
}

async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-pub-test-"));
  try {
    const { distDir, digests, commit, names } = makeFixtureDist(tmp);
    const tag = "v0.5.1";

    // 1. No existing release -> creates draft, publishes, verifies
    {
      let release = null;
      const res = await publishRelease(
        { tag, distDir },
        {
          getTagCommitSha: async () => commit,
          getReleaseByTag: async () => release,
          createDraftRelease: async (_t, assets) => {
            release = {
              draft: true,
              immutable: false,
              assets: makeAssetList(digests, assets.map((a) => path.basename(a))),
            };
          },
          uploadAssets: async () => {},
          publishDraftRelease: async () => {
            release.draft = false;
          },
          deleteRelease: async () => {
            throw new Error("Should not delete");
          },
        }
      );
      assert.strictEqual(res.action, "created");
    }

    // 2. Complete existing release with matching assets -> no-op
    {
      const complete = { draft: false, immutable: false, assets: makeAssetList(digests, names) };
      const res = await publishRelease(
        { tag, distDir },
        {
          getTagCommitSha: async () => commit,
          getReleaseByTag: async () => complete,
          createDraftRelease: async () => {
            throw new Error("Should not create");
          },
          uploadAssets: async () => {
            throw new Error("Should not upload");
          },
          publishDraftRelease: async () => {},
          deleteRelease: async () => {},
        }
      );
      assert.strictEqual(res.action, "already-complete");
    }

    // 3. Editable release missing assets -> uploads only missing
    {
      let release = { draft: false, immutable: false, assets: makeAssetList(digests, names.slice(0, 2)) };
      let uploaded = [];
      const res = await publishRelease(
        { tag, distDir },
        {
          getTagCommitSha: async () => commit,
          getReleaseByTag: async () => release,
          createDraftRelease: async () => {},
          uploadAssets: async (_t, missing) => {
            uploaded = missing.map((p) => path.basename(p));
            release = { draft: false, immutable: false, assets: makeAssetList(digests, names) };
          },
          publishDraftRelease: async () => {},
          deleteRelease: async () => {},
        }
      );
      assert.strictEqual(res.action, "recovered-missing-assets");
      assert.strictEqual(uploaded.length, names.length - 2);
    }

    // 4. Existing conflicting asset -> fails without uploading or deleting
    {
      const bad = makeAssetList(digests, names);
      bad[0] = { name: names[0], digest: "sha256:" + "0".repeat(64) };
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => ({ draft: false, immutable: false, assets: bad }),
              createDraftRelease: async () => {},
              uploadAssets: async () => {
                throw new Error("Must not overwrite conflicting asset");
              },
              publishDraftRelease: async () => {},
              deleteRelease: async () => {},
            }
          ),
        /does not match/
      );
    }

    // 5. Missing or unavailable remote digest -> fails
    {
      const unavail = makeAssetList(digests, names);
      unavail[0] = { name: names[0], digest: null };
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => ({ draft: false, immutable: false, assets: unavail }),
              createDraftRelease: async () => {},
              uploadAssets: async () => {},
              publishDraftRelease: async () => {},
              deleteRelease: async () => {},
            }
          ),
        /unavailable digest/
      );
    }

    // 6. Immutable release missing assets -> fails without upload
    {
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => ({
                draft: false,
                immutable: true,
                assets: makeAssetList(digests, names.slice(0, 1)),
              }),
              createDraftRelease: async () => {},
              uploadAssets: async () => {
                throw new Error("Must not upload to immutable release");
              },
              publishDraftRelease: async () => {},
              deleteRelease: async () => {},
            }
          ),
        /immutable/
      );
    }

    // 7. Existing draft -> fails and does NOT delete pre-existing draft
    {
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => ({ draft: true, immutable: false, assets: [] }),
              createDraftRelease: async () => {},
              uploadAssets: async () => {},
              publishDraftRelease: async () => {},
              deleteRelease: async () => {
                throw new Error("Must not delete pre-existing draft");
              },
            }
          ),
        /existing draft/
      );
    }

    // 8. Interrupted publication -> deletes draft created by current run
    {
      let deleted = false;
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => null,
              createDraftRelease: async () => {},
              uploadAssets: async () => {},
              publishDraftRelease: async () => {
                throw new Error("network interrupted");
              },
              deleteRelease: async () => {
                deleted = true;
              },
            }
          ),
        /network interrupted/
      );
      assert.strictEqual(deleted, true);
    }

    // 9. Concurrent publication race -> createDraft fails because peer created, recovers/verifies
    {
      let calls = 0;
      const res = await publishRelease(
        { tag, distDir },
        {
          getTagCommitSha: async () => commit,
          getReleaseByTag: async () => {
            calls += 1;
            if (calls === 1) return null;
            return { draft: false, immutable: false, assets: makeAssetList(digests, names) };
          },
          createDraftRelease: async () => {
            throw new Error("422 already_exists");
          },
          uploadAssets: async () => {},
          publishDraftRelease: async () => {},
          deleteRelease: async () => {
            throw new Error("Must not delete peer release");
          },
        }
      );
      assert.strictEqual(res.action, "already-complete");
    }

    // 10. Tag movement during release creation -> deletes own draft and fails
    {
      let tagChecks = 0;
      let deleted = false;
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => {
                tagChecks += 1;
                return tagChecks === 1 ? commit : "b".repeat(40);
              },
              getReleaseByTag: async () => null,
              createDraftRelease: async () => {},
              uploadAssets: async () => {},
              publishDraftRelease: async () => {},
              deleteRelease: async () => {
                deleted = true;
              },
            }
          ),
        /moved during release creation/
      );
      assert.strictEqual(deleted, true);
    }

    // 11. GitHub API failure when no release exists -> propagates error cleanly
    {
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => {
                throw new Error("502 Bad Gateway");
              },
              getReleaseByTag: async () => null,
              createDraftRelease: async () => {},
              uploadAssets: async () => {},
              publishDraftRelease: async () => {},
              deleteRelease: async () => {},
            }
          ),
        /502 Bad Gateway/
      );
    }

    console.log("[test-publish-release] PASS: all 11 release publication/recovery scenarios verified");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
