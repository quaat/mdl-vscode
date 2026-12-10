import { createGitHubReleaseDeps } from "./lib/gh-release-deps.mjs";
import { publishRelease } from "./lib/publish-release.mjs";

const tag = process.env.GITHUB_REF_NAME;
const repo = process.env.GITHUB_REPOSITORY;
if (!tag || !repo) {
  console.error("GITHUB_REF_NAME and GITHUB_REPOSITORY must be set.");
  process.exit(2);
}

const deps = createGitHubReleaseDeps({ repo });

publishRelease({ tag, distDir: "dist", log: (m) => console.log(`[publish-release] ${m}`) }, deps)
  .then((res) => {
    console.log(`[publish-release] PASS (${res.action}, state=${res.state})`);
  })
  .catch((err) => {
    console.error(`[publish-release] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
