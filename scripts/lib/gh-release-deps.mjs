import { execFileSync as defaultExecFileSync } from "node:child_process";
import path from "node:path";

/**
 * Create GitHub REST/CLI dependencies for transactional release publication.
 * Uses release IDs for draft ownership, asset uploads, publication (-F draft=false),
 * and cleanup, while supporting command-executor injection for automated tests.
 */
export function createGitHubReleaseDeps({ repo, execFileSync = defaultExecFileSync }) {
  if (!repo || typeof repo !== "string") {
    throw new Error("createGitHubReleaseDeps requires a non-empty repo ('owner/name').");
  }

  const execText = (args, opts = {}) =>
    execFileSync("gh", args, { encoding: "utf8", ...opts });

  const ghJson = (args) => {
    const out = execText(args);
    return JSON.parse(out);
  };

  const getReleaseById = async (releaseId) => {
    if (typeof releaseId !== "number" || !Number.isInteger(releaseId) || releaseId <= 0) {
      throw new Error(`Invalid releaseId for lookup: ${String(releaseId)}`);
    }
    try {
      return ghJson(["api", `repos/${repo}/releases/${String(releaseId)}`]);
    } catch (err) {
      const msg = err instanceof Error ? `${err.message} ${String(err.stderr ?? "")}` : String(err);
      if (/\b404\b|Not Found/i.test(msg)) {
        return null;
      }
      throw new Error(`GitHub API error querying release id=${String(releaseId)}: ${msg}`);
    }
  };

  const uploadAssets = async (_tag, assets, releaseId) => {
    if (typeof releaseId !== "number" || !Number.isInteger(releaseId) || releaseId <= 0) {
      throw new Error(`uploadAssets requires a confirmed numeric releaseId (got ${String(releaseId)}).`);
    }
    for (const assetPath of assets) {
      const assetName = encodeURIComponent(path.basename(assetPath));
      execFileSync(
        "gh",
        [
          "api",
          "--method",
          "POST",
          `https://uploads.github.com/repos/${repo}/releases/${String(releaseId)}/assets?name=${assetName}`,
          "-H",
          "Content-Type: application/octet-stream",
          "--input",
          assetPath,
        ],
        { stdio: "inherit" }
      );
    }
  };

  return {
    async getTagCommitSha(t) {
      let sha = execText(["api", `repos/${repo}/git/ref/tags/${t}`, "--jq", ".object.sha"]).trim();
      const type = execText(["api", `repos/${repo}/git/ref/tags/${t}`, "--jq", ".object.type"]).trim();
      if (type === "tag") {
        sha = execText(["api", `repos/${repo}/git/tags/${sha}`, "--jq", ".object.sha"]).trim();
      }
      return sha;
    },

    getReleaseById,

    async getReleaseByTag(t) {
      try {
        return ghJson(["api", `repos/${repo}/releases/tags/${t}`]);
      } catch (err) {
        const msg = err instanceof Error ? `${err.message} ${String(err.stderr ?? "")}` : String(err);
        if (/\b404\b|Not Found/i.test(msg)) {
          const raw = ghJson(["api", "--paginate", "--slurp", `repos/${repo}/releases?per_page=100`]);
          const list = Array.isArray(raw) ? (Array.isArray(raw[0]) ? raw.flat() : raw) : [];
          const matches = list.filter((r) => r && r.tag_name === t);
          if (matches.length > 1) {
            throw new Error(
              `Multiple releases found for tag '${t}' (${matches.map((m) => m.id).join(", ")}); resolve manually.`
            );
          }
          return matches[0] ?? null;
        }
        throw new Error(`GitHub API error querying release '${t}': ${msg}`);
      }
    },

    async createDraftRelease(t, assets) {
      const created = ghJson([
        "api",
        "--method",
        "POST",
        `repos/${repo}/releases`,
        "-f",
        `tag_name=${t}`,
        "-f",
        `name=MDL Language Support ${t}`,
        "-F",
        "draft=true",
        "-F",
        "generate_release_notes=true",
      ]);
      if (
        !created ||
        typeof created.id !== "number" ||
        !Number.isInteger(created.id) ||
        created.id <= 0 ||
        created.draft !== true ||
        created.tag_name !== t
      ) {
        throw new Error(
          `Draft release creation returned invalid identity metadata for '${t}': ${JSON.stringify(created)}`
        );
      }
      try {
        await uploadAssets(t, assets, created.id);
        const verified = await getReleaseById(created.id);
        if (!verified) {
          throw new Error(`Created draft release id=${String(created.id)} for '${t}' disappeared after asset upload.`);
        }
        return verified;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(
          `${reason} Draft release id=${String(created.id)} for '${t}' was preserved for manual inspection/recovery (delete only after inspection: gh api --method DELETE repos/${repo}/releases/${String(created.id)}).`
        );
      }
    },

    uploadAssets,

    async publishDraftRelease(_t, releaseId) {
      if (typeof releaseId !== "number" || !Number.isInteger(releaseId) || releaseId <= 0) {
        throw new Error(`publishDraftRelease requires a confirmed numeric releaseId (got ${String(releaseId)}).`);
      }
      execFileSync(
        "gh",
        ["api", "--method", "PATCH", `repos/${repo}/releases/${String(releaseId)}`, "-F", "draft=false"],
        { stdio: "inherit" }
      );
    },

    async deleteReleaseById(releaseId) {
      if (typeof releaseId !== "number" || !Number.isInteger(releaseId) || releaseId <= 0) {
        throw new Error(`deleteReleaseById requires a confirmed numeric releaseId (got ${String(releaseId)}).`);
      }
      execFileSync("gh", ["api", "--method", "DELETE", `repos/${repo}/releases/${String(releaseId)}`], {
        stdio: "inherit",
      });
    },
  };
}
