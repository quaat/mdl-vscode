import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function expectedReleaseAssets(version, distDir = "dist") {
  return [
    path.join(distDir, `mdl-language-${version}.vsix`),
    path.join(distDir, `mdl-tools-lint-${version}.tgz`),
    path.join(distDir, `mdl-tools-language-server-${version}.tgz`),
    path.join(distDir, `mdl-tools-formatter-${version}.tgz`),
    path.join(distDir, `mdl-tools-test-${version}.tgz`),
    path.join(distDir, "SHA256SUMS"),
    path.join(distDir, "PROVENANCE.json"),
  ];
}

export function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function verifyDistChecksumsAndProvenance(distDir, version) {
  const sumsPath = path.join(distDir, "SHA256SUMS");
  const provPath = path.join(distDir, "PROVENANCE.json");
  if (!fs.existsSync(sumsPath)) throw new Error(`Missing ${sumsPath}`);
  if (!fs.existsSync(provPath)) throw new Error(`Missing ${provPath}`);

  const lines = fs
    .readFileSync(sumsPath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const sumMap = new Map();
  for (const line of lines) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (!m) throw new Error(`Malformed SHA256SUMS line: ${line}`);
    sumMap.set(m[2], m[1].toLowerCase());
  }

  for (const relName of [
    `mdl-language-${version}.vsix`,
    `mdl-tools-lint-${version}.tgz`,
    `mdl-tools-language-server-${version}.tgz`,
    `mdl-tools-formatter-${version}.tgz`,
    `mdl-tools-test-${version}.tgz`,
  ]) {
    const expected = sumMap.get(relName);
    if (!expected) throw new Error(`SHA256SUMS missing entry for ${relName}`);
    const full = path.join(distDir, relName);
    if (!fs.existsSync(full)) throw new Error(`Missing artifact ${full}`);
    const actual = sha256File(full);
    if (actual !== expected) {
      throw new Error(`Checksum mismatch for ${relName}: ${actual} !== ${expected}`);
    }
  }

  const prov = JSON.parse(fs.readFileSync(provPath, "utf8"));
  if (!prov.commit || typeof prov.commit !== "string") {
    throw new Error("PROVENANCE.json missing commit SHA");
  }
  return prov;
}

function verifyRemoteInventory(release, assets) {
  const remoteByName = new Map();
  for (const a of release.assets ?? []) {
    remoteByName.set(a.name, a);
  }
  const missing = [];
  for (const assetPath of assets) {
    const name = path.basename(assetPath);
    const expectedDigest = `sha256:${sha256File(assetPath)}`;
    const remote = remoteByName.get(name);
    if (!remote) {
      missing.push(assetPath);
      continue;
    }
    if (!remote.digest || remote.digest === "unavailable") {
      throw new Error(`Remote asset ${name} has missing or unavailable digest.`);
    }
    if (remote.digest !== expectedDigest) {
      throw new Error(
        `Existing release asset ${name} does not match verified artifact (${remote.digest} !== ${expectedDigest}).`
      );
    }
  }
  return missing;
}

/**
 * Idempotent, non-destructive GitHub Release publication & recovery.
 * Never overwrites conflicting assets, never deletes pre-existing drafts,
 * and cleans up only a draft created by the current invocation.
 */
export async function publishRelease(options, deps) {
  const { tag, distDir = "dist", log = () => {} } = options;
  const version = tag.startsWith("v") ? tag.slice(1) : tag;
  const prov = verifyDistChecksumsAndProvenance(distDir, version);
  const assets = expectedReleaseAssets(version, distDir);

  const initialTagSha = await deps.getTagCommitSha(tag);
  if (initialTagSha !== prov.commit) {
    throw new Error(`Tag ${tag} points to ${initialTagSha}, expected ${prov.commit}`);
  }

  const reconcileExisting = async (release) => {
    if (release.draft) {
      throw new Error(`Release ${tag} is an existing draft; inspect it before re-running.`);
    }
    const missing = verifyRemoteInventory(release, assets);
    if (missing.length === 0) {
      log(`Release ${tag} already has all verified assets.`);
      return { action: "already-complete", uploaded: [] };
    }
    if (release.immutable) {
      throw new Error(`Release ${tag} is immutable and is missing verified assets.`);
    }
    await deps.uploadAssets(tag, missing);
    const after = await deps.getReleaseByTag(tag);
    if (!after) {
      throw new Error(`Release ${tag} disappeared after upload.`);
    }
    const stillMissing = verifyRemoteInventory(after, assets);
    if (stillMissing.length > 0) {
      throw new Error(
        `Release ${tag} still missing verified assets after upload: ${stillMissing.map((p) => path.basename(p)).join(", ")}`
      );
    }
    return { action: "recovered-missing-assets", uploaded: missing.map((p) => path.basename(p)) };
  };

  const existing = await deps.getReleaseByTag(tag);
  if (existing) {
    return reconcileExisting(existing);
  }

  let createdByUs = false;
  try {
    await deps.createDraftRelease(tag, assets);
    createdByUs = true;

    const postTagSha = await deps.getTagCommitSha(tag);
    if (postTagSha !== prov.commit) {
      throw new Error(`Tag ${tag} moved during release creation (${postTagSha} != ${prov.commit}).`);
    }

    await deps.publishDraftRelease(tag);
    const published = await deps.getReleaseByTag(tag);
    if (!published || published.draft) {
      throw new Error(`Release ${tag} was not finalized after publish.`);
    }
    const missing = verifyRemoteInventory(published, assets);
    if (missing.length > 0) {
      throw new Error(
        `Published release ${tag} missing verified assets: ${missing.map((p) => path.basename(p)).join(", ")}`
      );
    }
    return { action: "created", uploaded: assets.map((p) => path.basename(p)) };
  } catch (err) {
    if (createdByUs) {
      try {
        await deps.deleteRelease(tag);
      } catch {
        // Best-effort cleanup of our own partial draft
      }
      throw err;
    }
    // Check for concurrent publication race
    const raceExisting = await deps.getReleaseByTag(tag);
    if (raceExisting) {
      return reconcileExisting(raceExisting);
    }
    throw err;
  }
}
