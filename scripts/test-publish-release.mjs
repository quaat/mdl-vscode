import assert from "node:assert";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGitHubReleaseDeps } from "./lib/gh-release-deps.mjs";
import { publishRelease } from "./lib/publish-release.mjs";
import { expectedPackageArtifacts, expectedReleaseAssetNames } from "./lib/release-manifest.mjs";

function makeFixtureDist(tmp, version = "0.5.1", commit = "a".repeat(40)) {
  const distDir = path.join(tmp, "dist");
  fs.mkdirSync(distDir, { recursive: true });
  const names = expectedPackageArtifacts(version);
  const sums = [];
  const digests = new Map();
  const artifacts = {};
  for (const name of names) {
    const body = `artifact:${name}:${version}`;
    const full = path.join(distDir, name);
    fs.writeFileSync(full, body, "utf8");
    const h = crypto.createHash("sha256").update(body).digest("hex");
    sums.push(`${h}  ${name}`);
    digests.set(name, `sha256:${h}`);
    artifacts[name] = { sha256: h, bytes: Buffer.byteLength(body) };
  }
  const provBody = JSON.stringify({ schemaVersion: 1, version, tag: `v${version}`, commit, artifacts }, null, 2);
  fs.writeFileSync(path.join(distDir, "PROVENANCE.json"), provBody, "utf8");
  const provHash = crypto.createHash("sha256").update(provBody).digest("hex");
  digests.set("PROVENANCE.json", `sha256:${provHash}`);
  sums.push(`${provHash}  PROVENANCE.json`);
  const sumsBody = sums.join("\n") + "\n";
  fs.writeFileSync(path.join(distDir, "SHA256SUMS"), sumsBody, "utf8");
  digests.set("SHA256SUMS", `sha256:${crypto.createHash("sha256").update(sumsBody).digest("hex")}`);
  return { distDir, digests, commit, names: expectedReleaseAssetNames(version), sumsBody, provBody };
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
              id: 101,
              tag_name: tag,
              draft: true,
              immutable: false,
              assets: makeAssetList(digests, assets.map((a) => path.basename(a))),
            };
            return release;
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

    // 8. Ambiguous publication failure -> NEVER deletes once publish was attempted
    {
      let deletedById = false;
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir, visibilityRetries: 0, visibilityDelayMs: 0 },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => null,
              createDraftRelease: async (_t, assets) => ({
                id: 9001,
                tag_name: tag,
                draft: true,
                assets: makeAssetList(digests, assets.map((a) => path.basename(a))),
              }),
              uploadAssets: async () => {},
              publishDraftRelease: async () => {
                throw new Error("network interrupted");
              },
              deleteReleaseById: async () => {
                deletedById = true;
              },
            }
          ),
        /Publication state unknown/
      );
      assert.strictEqual(deletedById, false);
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
            return { id: 42, draft: false, immutable: false, assets: makeAssetList(digests, names) };
          },
          createDraftRelease: async () => {
            throw new Error("422 already_exists");
          },
          uploadAssets: async () => {},
          publishDraftRelease: async () => {},
          deleteReleaseById: async () => {
            throw new Error("Must not delete peer release");
          },
        }
      );
      assert.strictEqual(res.action, "already-complete");
    }

    // 10. Tag movement BEFORE publish -> preserves draft (0 auto-deletions) and provides manual recovery instructions
    {
      let tagChecks = 0;
      let deletedId = null;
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
              createDraftRelease: async (_t, assets) => ({
                id: 777,
                tag_name: tag,
                draft: true,
                assets: makeAssetList(digests, assets.map((a) => path.basename(a))),
              }),
              uploadAssets: async () => {},
              publishDraftRelease: async () => {},
              deleteReleaseById: async (id) => {
                deletedId = id;
              },
            }
          ),
        /moved before publication.*id=777.*never auto-deleted/
      );
      assert.strictEqual(deletedId, null);
    }

    // 11. GitHub API failure (non-404) when querying release -> propagates error, never treats as absent
    {
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => {
                throw new Error("502 Bad Gateway");
              },
              createDraftRelease: async () => {
                throw new Error("Should not create draft on API error");
              },
              uploadAssets: async () => {},
              publishDraftRelease: async () => {},
              deleteReleaseById: async () => {},
            }
          ),
        /502 Bad Gateway/
      );
    }

    // 12. Post-publication verification failure (tag moved after publish) -> NEVER deletes published release
    {
      let tagChecks = 0;
      let deletedById = false;
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir, visibilityRetries: 1, visibilityDelayMs: 0 },
            {
              getTagCommitSha: async () => {
                tagChecks += 1;
                return tagChecks <= 2 ? commit : "c".repeat(40);
              },
              getReleaseByTag: async () =>
                tagChecks <= 1
                  ? null
                  : { id: 888, draft: false, assets: makeAssetList(digests, names) },
              createDraftRelease: async (_t, assets) => ({
                id: 888,
                tag_name: tag,
                draft: true,
                assets: makeAssetList(digests, assets.map((a) => path.basename(a))),
              }),
              uploadAssets: async () => {},
              publishDraftRelease: async () => {},
              deleteReleaseById: async () => {
                deletedById = true;
              },
            }
          ),
        /moved after publication/
      );
      assert.strictEqual(deletedById, false);
    }

    // 13. Delayed visibility + ambiguous publish API error -> verifies published release and succeeds
    {
      let probes = 0;
      let deletedById = false;
      const res = await publishRelease(
        { tag, distDir, visibilityRetries: 3, visibilityDelayMs: 0 },
        {
          getTagCommitSha: async () => commit,
          getReleaseByTag: async () => {
            probes += 1;
            if (probes === 1) return null;
            if (probes === 2) return null;
            return { id: 999, draft: false, assets: makeAssetList(digests, names) };
          },
          createDraftRelease: async (_t, assets) => ({
            id: 999,
            tag_name: tag,
            draft: true,
            assets: makeAssetList(digests, assets.map((a) => path.basename(a))),
          }),
          uploadAssets: async () => {},
          publishDraftRelease: async () => {
            throw new Error("504 Gateway Timeout after commit");
          },
          deleteReleaseById: async () => {
            deletedById = true;
          },
        }
      );
      assert.strictEqual(res.action, "verified-after-ambiguous-publish");
      assert.strictEqual(res.state, "verified-published");
      assert.strictEqual(deletedById, false);
    }

    // 14. Duplicate and unexpected SHA256SUMS entries rejected
    {
      const badTmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-pub-badsums-"));
      try {
        const fx = makeFixtureDist(badTmp);
        const dupSums = fx.sumsBody + fx.sumsBody.split("\n")[0] + "\n";
        fs.writeFileSync(path.join(fx.distDir, "SHA256SUMS"), dupSums, "utf8");
        await assert.rejects(
          () =>
            publishRelease(
              { tag, distDir: fx.distDir },
              {
                getTagCommitSha: async () => fx.commit,
                getReleaseByTag: async () => null,
                createDraftRelease: async () => {},
                uploadAssets: async () => {},
                publishDraftRelease: async () => {},
                deleteReleaseById: async () => {},
              }
            ),
          /Duplicate SHA256SUMS entry/
        );
      } finally {
        fs.rmSync(badTmp, { recursive: true, force: true });
      }
    }

    // 15. Unverifiable draft assets fail closed before publish and preserve draft (never auto-deleted)
    {
      let deletedDraftId = null;
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => null,
              createDraftRelease: async () => ({ id: 901, tag_name: tag, draft: true }),
              uploadAssets: async () => {},
              publishDraftRelease: async () => {
                throw new Error("must not publish unverifiable draft");
              },
              deleteReleaseById: async (id) => {
                deletedDraftId = id;
              },
            }
          ),
        /metadata\/assets could not be verified.*id=901.*never auto-deleted/
      );
      assert.strictEqual(deletedDraftId, null);
    }

    // 16. Reject duplicate and unexpected remote assets
    {
      const complete = makeAssetList(digests, names);
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => ({
                id: 500,
                tag_name: tag,
                draft: false,
                immutable: false,
                assets: [complete[0], ...complete],
              }),
              createDraftRelease: async () => {
                throw new Error("Should not create");
              },
              uploadAssets: async () => {
                throw new Error("Should not upload");
              },
              publishDraftRelease: async () => {
                throw new Error("Should not publish");
              },
            }
          ),
        /duplicate asset entry/
      );

      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => ({
                id: 501,
                tag_name: tag,
                draft: false,
                immutable: false,
                assets: [...complete, { name: "evil-extra.tar.gz", digest: "sha256:0000" }],
              }),
              createDraftRelease: async () => {
                throw new Error("Should not create");
              },
              uploadAssets: async () => {
                throw new Error("Should not upload");
              },
              publishDraftRelease: async () => {
                throw new Error("Should not publish");
              },
            }
          ),
        /unexpected asset/
      );
    }

    // 17. Reject tag SHA movement during recovery and mismatched release ID
    {
      const partial = makeAssetList(digests, names).slice(0, -1);
      let shaCalls = 0;
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => {
                shaCalls += 1;
                return shaCalls <= 2 ? commit : "moved-sha";
              },
              getReleaseByTag: async () => ({ id: 601, tag_name: tag, draft: false, immutable: false, assets: partial }),
              getReleaseById: async (id) => ({
                id,
                tag_name: tag,
                draft: false,
                immutable: false,
                assets: makeAssetList(digests, names),
              }),
              createDraftRelease: async () => {
                throw new Error("Should not create");
              },
              uploadAssets: async () => {},
              publishDraftRelease: async () => {},
            }
          ),
        /Tag .* moved during asset recovery/
      );

      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => ({ id: 602, tag_name: tag, draft: false, immutable: false, assets: partial }),
              getReleaseById: async () => ({
                id: 999,
                tag_name: tag,
                draft: false,
                immutable: false,
                assets: makeAssetList(digests, names),
              }),
              createDraftRelease: async () => {
                throw new Error("Should not create");
              },
              uploadAssets: async () => {},
              publishDraftRelease: async () => {},
            }
          ),
        /Release identity changed during recovery/
      );
    }

    // 18. Refuse to infer ownership or auto-delete when createDraftRelease omits id
    {
      let deleted = false;
      let tagLookups = 0;
      await assert.rejects(
        () =>
          publishRelease(
            { tag, distDir },
            {
              getTagCommitSha: async () => commit,
              getReleaseByTag: async () => {
                tagLookups += 1;
                return null;
              },
              createDraftRelease: async () => ({ draft: true, tag_name: tag }),
              uploadAssets: async () => {},
              publishDraftRelease: async () => {},
              deleteReleaseById: async () => {
                deleted = true;
              },
            }
          ),
        /ownership could not be established/
      );
      assert.strictEqual(tagLookups, 1);
      assert.strictEqual(deleted, false);
    }

    // 19. Real GitHub CLI adapter (createGitHubReleaseDeps) with injectable executor
    {
      const calls = [];
      const draftAssets = makeAssetList(digests, names);
      let isDraft = true;
      const fakeExec = (cmd, args) => {
        assert.strictEqual(cmd, "gh");
        calls.push(args);
        if (args[0] === "api" && args[1] === "--method" && args[2] === "POST" && args[3] === `repos/quaat/mdl-vscode/releases`) {
          assert.ok(args.includes("-F"));
          assert.ok(args.includes("draft=true"));
          assert.ok(!args.includes("-f") || !args[args.indexOf("-f") + 1]?.startsWith("draft="));
          return JSON.stringify({ id: 777, tag_name: tag, draft: true, assets: [] });
        }
        if (args[0] === "api" && args[1] === "--method" && args[2] === "POST" && String(args[3]).startsWith("https://uploads.github.com/repos/quaat/mdl-vscode/releases/777/assets?name=")) {
          return "{}";
        }
        if (args[0] === "api" && args[1] === "repos/quaat/mdl-vscode/releases/777") {
          return JSON.stringify({ id: 777, tag_name: tag, draft: isDraft, assets: draftAssets });
        }
        if (args[0] === "api" && args[1] === "--method" && args[2] === "PATCH" && args[3] === "repos/quaat/mdl-vscode/releases/777") {
          // Verify -F draft=false (boolean), NEVER -f draft=false (string)
          const fIdx = args.indexOf("draft=false");
          assert.ok(fIdx > 0 && args[fIdx - 1] === "-F", `Expected '-F draft=false', got args: ${JSON.stringify(args)}`);
          isDraft = false;
          return JSON.stringify({ id: 777, tag_name: tag, draft: false });
        }
        if (args[0] === "api" && args[1] === `repos/quaat/mdl-vscode/releases/tags/${tag}`) {
          const err = new Error("404 Not Found");
          err.stderr = "HTTP 404 Not Found";
          throw err;
        }
        if (args[0] === "api" && args[1] === "--paginate") {
          return JSON.stringify([[]]);
        }
        if (args[0] === "api" && args[1] === `repos/quaat/mdl-vscode/git/ref/tags/${tag}`) {
          return args.includes(".object.type") ? "commit\n" : `${commit}\n`;
        }
        throw new Error(`Unexpected gh invocation: ${JSON.stringify(args)}`);
      };
      const ghDeps = createGitHubReleaseDeps({ repo: "quaat/mdl-vscode", execFileSync: fakeExec });
      const res = await publishRelease({ tag, distDir }, ghDeps);
      assert.strictEqual(res.action, "created");
      assert.strictEqual(res.state, "verified-published");
      const patchCall = calls.find((a) => a.includes("PATCH"));
      assert.ok(patchCall);

      // Verify non-404 API error is NOT treated as 404 absence
      const errDeps = createGitHubReleaseDeps({
        repo: "quaat/mdl-vscode",
        execFileSync: () => {
          const err = new Error("500 Internal Server Error");
          err.stderr = "HTTP 500";
          throw err;
        },
      });
      await assert.rejects(() => errDeps.getReleaseById(777), /GitHub API error/);
    }

    // 20. createGitHubReleaseDeps preserves newly created draft (0 DELETE calls) if asset upload fails mid-way
    {
      let deletedDraftId = null;
      const failUploadDeps = createGitHubReleaseDeps({
        repo: "quaat/mdl-vscode",
        execFileSync: (_cmd, args) => {
          if (args[0] === "api" && args[1] === "--method" && args[2] === "POST" && args[3] === "repos/quaat/mdl-vscode/releases") {
            return JSON.stringify({ id: 808, tag_name: tag, draft: true, assets: [] });
          }
          if (args[0] === "api" && args[1] === "--method" && args[2] === "POST" && String(args[3]).includes("/assets?")) {
            throw new Error("HTTP 502 Bad Gateway during upload");
          }
          if (args[0] === "api" && args[1] === "--method" && args[2] === "DELETE") {
            deletedDraftId = 808;
            throw new Error("Must never automatically DELETE release");
          }
          throw new Error(`Unexpected gh invocation: ${JSON.stringify(args)}`);
        },
      });
      await assert.rejects(
        () => failUploadDeps.createDraftRelease(tag, [path.join(distDir, names[0])]),
        /502 Bad Gateway.*Draft release id=808.*preserved for manual inspection\/recovery/
      );
      assert.strictEqual(deletedDraftId, null);
    }

    console.log("[test-publish-release] PASS: all 20 release transaction safety scenarios verified");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
