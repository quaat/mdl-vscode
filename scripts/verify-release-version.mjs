import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, "..");

const STRICT_SEMVER_RE = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
const SEMVER_TAG_RE = /^v((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))$/;

export function verifyReleaseVersion({
  rootDir = DEFAULT_ROOT,
  tag,
  checkSyncOnly = false,
} = {}) {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const expectedVersion = rootPkg.version;
  if (!STRICT_SEMVER_RE.test(expectedVersion)) {
    throw new Error(`Root package.json version '${expectedVersion}' is not valid X.Y.Z semver.`);
  }

  if (!checkSyncOnly) {
    if (!tag) {
      throw new Error("Missing release tag (pass --tag vX.Y.Z or set GITHUB_REF_NAME).");
    }
    const m = SEMVER_TAG_RE.exec(tag);
    if (!m) {
      throw new Error(`Malformed release tag '${tag}'; expected vMAJOR.MINOR.PATCH.`);
    }
    if (m[1] !== expectedVersion) {
      throw new Error(
        `Tag version '${m[1]}' does not match root package.json version '${expectedVersion}'.`
      );
    }
  }

  const pkgsDir = path.join(rootDir, "packages");
  const pkgDirs = fs
    .readdirSync(pkgsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const dir of pkgDirs) {
    const pkgPath = path.join(pkgsDir, dir, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    if (pkg.version !== expectedVersion) {
      throw new Error(
        `Package '${dir}' version '${pkg.version}' does not match root '${expectedVersion}'.`
      );
    }
    for (const depField of ["dependencies", "devDependencies", "peerDependencies"]) {
      const deps = pkg[depField];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, ver] of Object.entries(deps)) {
        if (typeof ver !== "string") continue;
        if (ver.startsWith("^") || ver.startsWith("~") || ver === "*") {
          throw new Error(`Unpinned dependency '${name}': '${ver}' in packages/${dir}/package.json.`);
        }
        if (name.startsWith("@mdl-tools/") && ver !== expectedVersion) {
          throw new Error(
            `Internal dependency '${name}' in packages/${dir}/package.json is '${ver}', expected '${expectedVersion}'.`
          );
        }
      }
    }
  }

  const lockPath = path.join(rootDir, "package-lock.json");
  if (!fs.existsSync(lockPath)) {
    throw new Error("Missing package-lock.json.");
  }
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  if (lock.version !== expectedVersion) {
    throw new Error(
      `package-lock.json top-level version '${lock.version}' does not match '${expectedVersion}'.`
    );
  }
  if (lock.packages?.[""]?.version !== expectedVersion) {
    throw new Error(
      `package-lock.json packages[""].version '${lock.packages?.[""]?.version}' does not match '${expectedVersion}'.`
    );
  }
  for (const dir of pkgDirs) {
    const key = `packages/${dir}`;
    if (lock.packages?.[key]?.version !== expectedVersion) {
      throw new Error(
        `package-lock.json packages["${key}"].version '${lock.packages?.[key]?.version}' does not match '${expectedVersion}'.`
      );
    }
  }

  return expectedVersion;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let tag = process.env.GITHUB_REF_NAME;
  let checkSyncOnly = false;
  let rootDir = DEFAULT_ROOT;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--tag" && i + 1 < args.length) tag = args[++i];
    else if (args[i] === "--check-sync") checkSyncOnly = true;
    else if (args[i] === "--root" && i + 1 < args.length) rootDir = path.resolve(args[++i]);
  }
  const ver = verifyReleaseVersion({ rootDir, tag, checkSyncOnly });
  console.log(`[verify-release-version] PASS: version ${ver} synchronized`);
}
