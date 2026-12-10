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
  const expectedNames = new Set(assets.map((assetPath) => path.basename(assetPath)));
  const remoteByName = new Map();
  for (const a of release.assets ?? []) {
    if (!a || typeof a.name !== "string") {
      throw new Error("Remote release contains malformed asset entry without name.");
    }
    if (remoteByName.has(a.name)) {
      throw new Error(`Remote release contains duplicate asset entry '${a.name}'.`);
    }
    if (!expectedNames.has(a.name)) {
      throw new Error(`Remote release contains unexpected asset '${a.name}'.`);
    }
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
 * - Failed/ambiguous drafts, published releases, externally created drafts, and unknown-state
 *   releases are NEVER automatically deleted; manual inspection/recovery instructions are emitted.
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
    if (release.tag_name !== undefined && release.tag_name !== tag) {
      throw new Error(`Release tag mismatch: expected '${tag}', got '${String(release.tag_name)}'.`);
    }
    if (release.draft) {
      throw new Error(`Release ${tag} (id=${String(release.id ?? "unknown")}) is an existing draft; inspect it before re-running.`);
    }
    const missing = verifyRemoteInventory(release, assets);
    if (missing.length === 0) {
      const verifiedSha = await deps.getTagCommitSha(tag);
      if (verifiedSha !== prov.commit) {
        throw new Error(`Tag ${tag} moved during reconciliation (${verifiedSha} != ${prov.commit}).`);
      }
      log(`Release ${tag} already has all verified assets.`);
      return { action: "already-complete", state: "verified-published", uploaded: [] };
    }
    if (release.immutable) {
      throw new Error(`Release ${tag} is immutable and is missing verified assets.`);
    }
    const preRecoverySha = await deps.getTagCommitSha(tag);
    if (preRecoverySha !== prov.commit) {
      throw new Error(`Tag ${tag} moved before asset recovery (${preRecoverySha} != ${prov.commit}).`);
    }
    await deps.uploadAssets(tag, missing, release.id);
    const after =
      typeof deps.getReleaseById === "function" && release.id !== undefined
        ? await deps.getReleaseById(release.id)
        : await deps.getReleaseByTag(tag);
    if (!after) {
      throw new Error(`Release ${tag} disappeared after upload.`);
    }
    if (release.id !== undefined && after.id !== undefined && after.id !== release.id) {
      throw new Error(`Release identity changed during recovery (expected id=${String(release.id)}, got ${String(after.id)}).`);
    }
    if (after.tag_name !== undefined && after.tag_name !== tag) {
      throw new Error(`Recovered release tag mismatch: expected '${tag}', got '${String(after.tag_name)}'.`);
    }
    if (after.draft) {
      throw new Error(`Recovered release ${tag} unexpectedly reverted to draft state.`);
    }
    const postRecoverySha = await deps.getTagCommitSha(tag);
    if (postRecoverySha !== prov.commit) {
      throw new Error(`Tag ${tag} moved during asset recovery (${postRecoverySha} != ${prov.commit}).`);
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
    if (
      !created ||
      typeof created.id !== "number" ||
      !Number.isInteger(created.id) ||
      created.id <= 0 ||
      created.draft !== true ||
      created.tag_name !== tag
    ) {
      state = "unknown";
      throw new Error(
        `Draft release ownership could not be established directly from createDraftRelease response for '${tag}' (manual recovery required).`
      );
    }
    ownedDraftId = created.id;
    state = "owned-draft";

    // Verify all assets and digests BEFORE transitioning draft to public visibility
    const draftObj = Array.isArray(created.assets)
      ? created
      : typeof deps.getReleaseById === "function"
        ? await deps.getReleaseById(ownedDraftId)
        : null;
    if (!draftObj || !Array.isArray(draftObj.assets)) {
      throw new Error(`Draft release ${tag} metadata/assets could not be verified before publish.`);
    }
    if (draftObj.id !== undefined && draftObj.id !== ownedDraftId) {
      throw new Error(`Draft release identity mismatch before publish (${String(draftObj.id)} !== ${String(ownedDraftId)}).`);
    }
    if (!draftObj.draft) {
      throw new Error(`Draft release ${tag} (id=${String(ownedDraftId)}) is unexpectedly already published before publish step.`);
    }
    if (draftObj.tag_name !== undefined && draftObj.tag_name !== tag) {
      throw new Error(`Draft release tag mismatch before publish: expected '${tag}', got '${String(draftObj.tag_name)}'.`);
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
      const postProbe =
        typeof deps.getReleaseById === "function"
          ? await deps.getReleaseById(ownedDraftId).catch(() => null)
          : await waitForVisibleRelease(
              deps.getReleaseByTag,
              tag,
              visibilityRetries,
              visibilityDelayMs
            ).catch(() => null);
      if (
        postProbe &&
        !postProbe.draft &&
        (postProbe.id === undefined || postProbe.id === ownedDraftId) &&
        (postProbe.tag_name === undefined || postProbe.tag_name === tag)
      ) {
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
    const published =
      typeof deps.getReleaseById === "function"
        ? await deps.getReleaseById(ownedDraftId)
        : await waitForVisibleRelease(
            deps.getReleaseByTag,
            tag,
            visibilityRetries,
            visibilityDelayMs
          );
    if (!published || published.draft) {
      state = "unknown";
      throw new Error(`Publication state unknown: release ${tag} not visible as published after publish call.`);
    }
    if (published.id !== undefined && published.id !== ownedDraftId) {
      state = "unknown";
      throw new Error(`Published release identity mismatch (${String(published.id)} !== ${String(ownedDraftId)}).`);
    }
    if (published.tag_name !== undefined && published.tag_name !== tag) {
      state = "unknown";
      throw new Error(`Published release tag mismatch (${String(published.tag_name)} !== ${tag}).`);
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
    // If creation raced with another publisher before we ever attempted publish, reconcile cleanly.
    if (state === "absent") {
      const raceExisting = await deps.getReleaseByTag(tag);
      if (raceExisting) {
        return reconcileExisting(raceExisting);
      }
    }

    // F-23: Never automatically delete any release (draft, published, external, or ambiguous).
    // Preserve failed/ambiguous releases and emit actionable manual recovery instructions.
    if (ownedDraftId !== null) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `${msg} Release ${tag} (id=${String(ownedDraftId)}, state=${state}) was preserved and never auto-deleted. Inspect it on GitHub and complete or delete it manually before retrying.`
      );
    }
    throw err;
  }
}
