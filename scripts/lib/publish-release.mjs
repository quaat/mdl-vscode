import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  expectedChecksummedEntries,
  expectedPackageArtifacts,
  expectedReleaseAssets,
} from "./release-manifest.mjs";

export { expectedReleaseAssets };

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

  const expectedEntries = new Set(expectedChecksummedEntries(version));
  const sumMap = new Map();
  for (const line of lines) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (!m) throw new Error(`Malformed SHA256SUMS line: ${line}`);
    const name = m[2];
    if (sumMap.has(name)) {
      throw new Error(`Duplicate SHA256SUMS entry for ${name}`);
    }
    if (!expectedEntries.has(name)) {
      throw new Error(`Unexpected SHA256SUMS entry: ${name}`);
    }
    sumMap.set(name, m[1].toLowerCase());
  }

  for (const relName of expectedEntries) {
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
  if (prov.schemaVersion !== 1) {
    throw new Error(`PROVENANCE.json invalid schemaVersion: ${String(prov.schemaVersion)}`);
  }
  if (prov.version !== version) {
    throw new Error(`PROVENANCE.json version mismatch: ${String(prov.version)} !== ${version}`);
  }
  if (prov.tag && prov.tag !== `v${version}`) {
    throw new Error(`PROVENANCE.json tag mismatch: ${String(prov.tag)} !== v${version}`);
  }
  if (!prov.commit || typeof prov.commit !== "string") {
    throw new Error("PROVENANCE.json missing commit SHA");
  }
  const provArtifacts = prov.artifacts ?? {};
  const expectedPkgs = expectedPackageArtifacts(version);
  for (const key of Object.keys(provArtifacts)) {
    if (!expectedPkgs.includes(key)) {
      throw new Error(`Unexpected artifact in PROVENANCE.json: ${key}`);
    }
  }
  for (const pkgName of expectedPkgs) {
    const entry = provArtifacts[pkgName];
    if (!entry) {
      throw new Error(`PROVENANCE.json missing artifact ${pkgName}`);
    }
    const actualHash = sumMap.get(pkgName);
    if (entry.sha256 !== actualHash) {
      throw new Error(`PROVENANCE.json digest mismatch for ${pkgName}: ${entry.sha256} !== ${actualHash}`);
    }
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

async function waitForVisibleRelease(getReleaseByTag, tag, retries = 3, delayMs = 250) {
  for (let i = 0; i <= retries; i++) {
    const rel = await getReleaseByTag(tag);
    if (rel && !rel.draft) return rel;
    if (i < retries && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return null;
}

/**
 * Transaction-safe GitHub Release publication & recovery.
 *
 * Lifecycle states:
 *   absent -> owned-draft -> verified-draft -> publish-attempted -> published -> verified-published
 *                                                 \-> unknown (never deleted!)
 *
 * Invariants:
 * - Draft cleanup only ever targets an invocation-owned draft by its immutable release ID,
 *   and ONLY before `publish-attempted`.
 * - Published releases, externally created drafts, and unknown-state releases are NEVER deleted.
 * - API errors (non-404) are never mistaken for release absence.
 */
export async function publishRelease(options, deps) {
  const { tag, distDir = "dist", log = () => {}, visibilityRetries = 3, visibilityDelayMs = 250 } = options;
  const version = tag.startsWith("v") ? tag.slice(1) : tag;
  const prov = verifyDistChecksumsAndProvenance(distDir, version);
  const assets = expectedReleaseAssets(version, distDir);

  const initialTagSha = await deps.getTagCommitSha(tag);
  if (initialTagSha !== prov.commit) {
    throw new Error(`Tag ${tag} points to ${initialTagSha}, expected ${prov.commit}`);
  }

  const reconcileExisting = async (release) => {
    if (release.draft) {
      throw new Error(`Release ${tag} (id=${String(release.id ?? "unknown")}) is an existing draft; inspect it before re-running.`);
    }
    const missing = verifyRemoteInventory(release, assets);
    if (missing.length === 0) {
      log(`Release ${tag} already has all verified assets.`);
      return { action: "already-complete", state: "verified-published", uploaded: [] };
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
    return {
      action: "recovered-missing-assets",
      state: "verified-published",
      uploaded: missing.map((p) => path.basename(p)),
    };
  };

  let state = "absent";
  const existing = await deps.getReleaseByTag(tag);
  if (existing) {
    state = existing.draft ? "existing-draft" : "published";
    return reconcileExisting(existing);
  }

  let ownedDraftId = null;
  try {
    const created = await deps.createDraftRelease(tag, assets);
    state = "owned-draft";
    if (created && created.id !== undefined) {
      ownedDraftId = created.id;
    } else {
      const fetchedDraft = await deps.getReleaseByTag(tag);
      if (fetchedDraft?.draft && fetchedDraft.id !== undefined) {
        ownedDraftId = fetchedDraft.id;
      }
    }

    // Verify all assets and digests BEFORE transitioning draft to public visibility
    const draftObj =
      created && Array.isArray(created.assets) ? created : await deps.getReleaseByTag(tag);
    if (!draftObj || !Array.isArray(draftObj.assets)) {
      throw new Error(`Draft release ${tag} metadata/assets could not be verified before publish.`);
    }
    const missingInDraft = verifyRemoteInventory(draftObj, assets);
    if (missingInDraft.length > 0) {
      throw new Error(
        `Draft release ${tag} missing verified assets before publish: ${missingInDraft.map((p) => path.basename(p)).join(", ")}`
      );
    }
    state = "verified-draft";

    // Recheck tag SHA immediately before publishing
    const prePublishTagSha = await deps.getTagCommitSha(tag);
    if (prePublishTagSha !== prov.commit) {
      throw new Error(`Tag ${tag} moved before publication (${prePublishTagSha} != ${prov.commit}).`);
    }

    state = "publish-attempted";
    try {
      await deps.publishDraftRelease(tag, ownedDraftId);
    } catch (pubErr) {
      state = "unknown";
      const postProbe = await waitForVisibleRelease(
        deps.getReleaseByTag,
        tag,
        visibilityRetries,
        visibilityDelayMs
      ).catch(() => null);
      if (postProbe) {
        const missing = verifyRemoteInventory(postProbe, assets);
        const postTagSha = await deps.getTagCommitSha(tag);
        if (postTagSha !== prov.commit) {
          throw new Error(`Tag ${tag} moved after ambiguous publish (${postTagSha} != ${prov.commit}).`);
        }
        if (missing.length === 0) {
          state = "verified-published";
          return {
            action: "verified-after-ambiguous-publish",
            state,
            uploaded: assets.map((p) => path.basename(p)),
          };
        }
      }
      throw new Error(
        `Publication state unknown for ${tag} (release preserved, never auto-deleted): ${pubErr instanceof Error ? pubErr.message : String(pubErr)}`
      );
    }

    state = "published";
    const published = await waitForVisibleRelease(
      deps.getReleaseByTag,
      tag,
      visibilityRetries,
      visibilityDelayMs
    );
    if (!published || published.draft) {
      state = "unknown";
      throw new Error(`Publication state unknown: release ${tag} not visible as published after publish call.`);
    }
    const postTagSha = await deps.getTagCommitSha(tag);
    if (postTagSha !== prov.commit) {
      throw new Error(`Tag ${tag} moved after publication (${postTagSha} != ${prov.commit}).`);
    }
    const missing = verifyRemoteInventory(published, assets);
    if (missing.length > 0) {
      throw new Error(
        `Published release ${tag} missing verified assets: ${missing.map((p) => path.basename(p)).join(", ")}`
      );
    }
    state = "verified-published";
    return { action: "created", state, uploaded: assets.map((p) => path.basename(p)) };
  } catch (err) {
    // Only clean up an invocation-owned draft by its immutable ID BEFORE publish was attempted.
    if (
      ownedDraftId !== null &&
      (state === "owned-draft" || state === "verified-draft") &&
      typeof deps.deleteReleaseById === "function"
    ) {
      try {
        await deps.deleteReleaseById(ownedDraftId);
      } catch {
        // Best-effort cleanup of our own un-published draft
      }
      throw err;
    }

    // If creation raced with another publisher before we ever attempted publish, reconcile cleanly.
    if (state === "absent") {
      const raceExisting = await deps.getReleaseByTag(tag);
      if (raceExisting) {
        return reconcileExisting(raceExisting);
      }
    }
    throw err;
  }
}
