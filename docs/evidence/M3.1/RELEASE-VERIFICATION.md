# M3.1 Release Verification (`0.3.1`)

## Packaged Artifacts & SHA-256 Checksums (`dist/SHA256SUMS`)

- `mdl-language-0.3.1.vsix`: `1d094248ed48be5e4404b149c455bb3bc0c99e0b16fc4d67abaa0ed82dec3b48` (`13` files, `276.23 KB`)
- `mdl-tools-lint-0.3.1.tgz`: `dd2a41b4bebadb95a4a6a7903df60937f4da1c3c09d1a599379daf2c819e8681` (`4` files, `73.1 kB`)
- `mdl-tools-language-server-0.3.1.tgz`: `3ea5901190e2499b6e1e26f68ee8cbea4147f08fe360b58c232f5e8294d85b02` (`4` files, `132.1 kB`)

## Verification Commands & Results

- `node scripts/verify-release-version.mjs --check-sync`: `PASS` (all 7 workspace packages, root, internal `@mdl-tools/*` deps, and `package-lock.json` at `0.3.1`).
- `node scripts/test-release-guards.mjs`: `PASS` (malformed tags, version mismatches, missing artifacts, and unexpected archive entries rejected).
- `node scripts/verify-package-contents.mjs`: `PASS` (explicit allowlist verified for VSIX, lint tarball, and LSP tarball).
- `node scripts/smoke-vsix.mjs`: `PASS` (`quaat.mdl-language@0.3.1` installed and listed in isolated VS Code profile).
- `npm_config_cache=/tmp/npm-cache node scripts/smoke-lint-pkg.mjs`: `PASS` (`mdl-tools-lint-0.3.1.tgz` installed in isolated dir and verified).
- `npm_config_cache=/tmp/npm-cache node scripts/smoke-lsp-pkg.mjs`: `PASS` (`mdl-tools-language-server-0.3.1.tgz` installed in isolated dir and verified over stdio LSP).

## Maintainer Release Action (Not Executed Automatically)

No public release tag has been created or pushed. Once the PR is merged to `main` and a GitHub Tag Protection Ruleset is enabled for `v*.*.*`, create and push the release tag with:

```bash
git checkout main && git pull --ff-only
git tag -a v0.3.1 -m "Release v0.3.1"
git push origin v0.3.1
```
