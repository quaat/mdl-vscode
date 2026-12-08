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
    } catch {
      return null;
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
  },
  async uploadAssets(t, assets) {
    execFileSync("gh", ["release", "upload", t, "--repo", repo, ...assets], {
      stdio: "inherit",
    });
  },
  async publishDraftRelease(t) {
    execFileSync("gh", ["release", "edit", t, "--repo", repo, "--draft=false"], {
      stdio: "inherit",
    });
  },
  async deleteRelease(t) {
    execFileSync("gh", ["release", "delete", t, "--repo", repo, "--yes"], {
      stdio: "inherit",
    });
  },
};

publishRelease({ tag, distDir: "dist", log: (m) => console.log(`[publish-release] ${m}`) }, deps)
  .then((res) => {
    console.log(`[publish-release] PASS (${res.action})`);
  })
  .catch((err) => {
    console.error(`[publish-release] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
