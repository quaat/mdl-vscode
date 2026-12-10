import { execFileSync } from "node:child_process";
import { publishRelease } from "./lib/publish-release.mjs";

const tag = process.env.GITHUB_REF_NAME;
const repo = process.env.GITHUB_REPOSITORY;
if (!tag || !repo) {
  console.error("GITHUB_REF_NAME and GITHUB_REPOSITORY must be set.");
  process.exit(2);
}

function ghJson(args) {
  const out = execFileSync("gh", args, { encoding: "utf8" });
  return JSON.parse(out);
}

const deps = {
  async getTagCommitSha(t) {
    let sha = execFileSync("gh", ["api", `repos/${repo}/git/ref/tags/${t}`, "--jq", ".object.sha"], {
      encoding: "utf8",
    }).trim();
    const type = execFileSync("gh", ["api", `repos/${repo}/git/ref/tags/${t}`, "--jq", ".object.type"], {
      encoding: "utf8",
    }).trim();
    if (type === "tag") {
      sha = execFileSync("gh", ["api", `repos/${repo}/git/tags/${sha}`, "--jq", ".object.sha"], {
        encoding: "utf8",
      }).trim();
    }
    return sha;
  },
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
          throw new Error(`Multiple releases found for tag '${t}' (${matches.map((m) => m.id).join(", ")}); resolve manually.`);
        }
        return matches[0] ?? null;
      }
      throw new Error(`GitHub API error querying release '${t}': ${msg}`);
    }
  },
  async createDraftRelease(t, assets) {
    execFileSync(
      "gh",
      [
        "release",
        "create",
        t,
        "--draft",
        "--verify-tag",
        "--repo",
        repo,
        "--title",
        `MDL Language Support ${t}`,
        "--generate-notes",
        ...assets,
      ],
      { stdio: "inherit" }
    );
    const raw = ghJson(["api", "--paginate", "--slurp", `repos/${repo}/releases?per_page=100`]);
    const list = Array.isArray(raw) ? (Array.isArray(raw[0]) ? raw.flat() : raw) : [];
    const drafts = list.filter((r) => r && r.tag_name === t && r.draft);
    if (drafts.length !== 1) {
      throw new Error(`Expected exactly 1 draft release for '${t}' after creation, found ${drafts.length}.`);
    }
    return drafts[0];
  },
  async uploadAssets(t, assets) {
    execFileSync("gh", ["release", "upload", t, "--repo", repo, ...assets], {
      stdio: "inherit",
    });
  },
  async publishDraftRelease(t, releaseId) {
    if (releaseId !== undefined && releaseId !== null) {
      execFileSync(
        "gh",
        ["api", "--method", "PATCH", `repos/${repo}/releases/${String(releaseId)}`, "-f", "draft=false"],
        { stdio: "inherit" }
      );
      return;
    }
    execFileSync("gh", ["release", "edit", t, "--repo", repo, "--draft=false"], {
      stdio: "inherit",
    });
  },
  async deleteReleaseById(releaseId) {
    execFileSync("gh", ["api", "--method", "DELETE", `repos/${repo}/releases/${String(releaseId)}`], {
      stdio: "inherit",
    });
  },
};

publishRelease({ tag, distDir: "dist", log: (m) => console.log(`[publish-release] ${m}`) }, deps)
  .then((res) => {
    console.log(`[publish-release] PASS (${res.action}, state=${res.state})`);
  })
  .catch((err) => {
    console.error(`[publish-release] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
