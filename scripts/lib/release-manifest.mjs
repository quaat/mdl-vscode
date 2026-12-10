import path from "node:path";

/**
 * Single authoritative release artifact inventory (Workstream B: 9-artifact release).
 */
export function expectedPackageArtifacts(version) {
  return [
    `mdl-language-${version}.vsix`,
    `mdl-tools-lint-${version}.tgz`,
    `mdl-tools-language-server-${version}.tgz`,
    `mdl-tools-formatter-${version}.tgz`,
    `mdl-tools-test-${version}.tgz`,
    `mdl-tools-repl-${version}.tgz`,
    `mdl-emacs-${version}.tar.gz`,
  ];
}

export function expectedChecksummedEntries(version) {
  return [...expectedPackageArtifacts(version), "PROVENANCE.json"];
}

export function expectedReleaseAssetNames(version) {
  return [...expectedPackageArtifacts(version), "SHA256SUMS", "PROVENANCE.json"];
}

export function expectedReleaseAssets(version, distDir = "dist") {
  return expectedReleaseAssetNames(version).map((name) => path.join(distDir, name));
}
