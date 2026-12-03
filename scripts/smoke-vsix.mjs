import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const pkg = JSON.parse(
  fs.readFileSync(path.join(ROOT, "packages", "vscode-mdl", "package.json"), "utf8")
);
const vsixPath = path.join(ROOT, "dist", `${pkg.name}-${pkg.version}.vsix`);

if (!fs.existsSync(vsixPath)) {
  console.error(`[smoke-vsix] Missing VSIX: ${vsixPath}`);
  process.exit(1);
}

// Verify VSIX contents via unzip -l (or python zipfile)
const listOut = execFileSync(
  "python3",
  [
    "-c",
    "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print('\\n'.join(sorted(z.namelist())))",
    vsixPath,
  ],
  { encoding: "utf8" }
);

const required = [
  "extension/dist/extension.js",
  "extension/dist/server.js",
  "extension/package.json",
  "extension/syntaxes/mdl.tmLanguage.json",
  "extension/language-configuration.json",
  "extension/snippets/mdl.code-snippets",
  "extension/data/manual-index.json",
  "extension/LICENSE.txt",
];
for (const req of required) {
  if (!listOut.includes(req)) {
    console.error(`[smoke-vsix] Missing expected VSIX entry: ${req}`);
    process.exit(1);
  }
}

// Isolated install smoke test if `code` CLI is available
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-vsix-smoke-"));
try {
  execFileSync(
    "code",
    [
      "--user-data-dir",
      path.join(tmp, "user"),
      "--extensions-dir",
      path.join(tmp, "ext"),
      "--install-extension",
      vsixPath,
    ],
    { stdio: "inherit" }
  );
  const installed = execFileSync(
    "code",
    [
      "--user-data-dir",
      path.join(tmp, "user"),
      "--extensions-dir",
      path.join(tmp, "ext"),
      "--list-extensions",
      "--show-versions",
    ],
    { encoding: "utf8" }
  );
  const expectedId = `${pkg.publisher}.${pkg.name}@${pkg.version}`;
  if (!installed.includes(expectedId)) {
    throw new Error(`Expected ${expectedId} in installed extensions, got:\n${installed}`);
  }
  console.log(`[smoke-vsix] PASS: ${expectedId} verified`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
