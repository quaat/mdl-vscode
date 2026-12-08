import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const vscodeMdlDir = path.join(ROOT, "packages", "vscode-mdl");
const require = createRequire(path.join(vscodeMdlDir, "package.json"));
const { downloadAndUnzipVSCode } = require("@vscode/test-electron");

const pkg = JSON.parse(
  fs.readFileSync(path.join(vscodeMdlDir, "package.json"), "utf8")
);
const vsixPath = path.join(ROOT, "dist", `${pkg.name}-${pkg.version}.vsix`);

if (!fs.existsSync(vsixPath)) {
  console.error(`[smoke-vsix] Missing VSIX: ${vsixPath}`);
  process.exit(1);
}

// Verify VSIX archive contents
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
  "extension/dist/debugAdapter.js",
  "extension/package.json",
  "extension/syntaxes/mdl.tmLanguage.json",
  "extension/language-configuration.json",
  "extension/snippets/mdl.code-snippets",
  "extension/schemas/mdl.project.schema.json",
  "extension/data/manual-index.json",
  "extension/LICENSE.txt",
];
const vsixEntries = new Set(listOut.split(/\r?\n/));
for (const req of required) {
  if (!vsixEntries.has(req)) {
    console.error(`[smoke-vsix] Missing expected VSIX entry: ${req}`);
    process.exit(1);
  }
}

const vscodeVersion = process.env.VSCODE_TEST_VERSION || "1.90.2";
const exePath = await downloadAndUnzipVSCode({ version: vscodeVersion });
const cliScript = (() => {
  if (process.platform === "darwin") {
    return path.resolve(path.dirname(exePath), "..", "Resources", "app", "bin", "code");
  }
  if (process.platform === "win32") {
    return path.resolve(path.dirname(exePath), "bin", "code.cmd");
  }
  return path.resolve(path.dirname(exePath), "bin", "code");
})();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-vsix-smoke-"));
try {
  const userDir = path.join(tmp, "user");
  const extDir = path.join(tmp, "ext");
  const wsDir = path.join(tmp, "workspace");
  const harnessDir = path.join(tmp, "harness");
  fs.mkdirSync(path.join(userDir, "User"), { recursive: true });
  fs.mkdirSync(extDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(harnessDir, { recursive: true });
  fs.writeFileSync(
    path.join(harnessDir, "package.json"),
    JSON.stringify({
      name: "mdl-vsix-test-harness",
      publisher: "quaat-test",
      version: "0.0.0",
      engines: { vscode: "^1.90.0" },
    }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(wsDir, "main.mdl"),
    "<DEFINE ADD1 (X) #DECL ((X) FIX) <+ .X 1>>\n<ADD1 2>\n<NTH>\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(wsDir, "sample.mdl"),
    "<DEFINE FOO ()\n  1>\n",
    "utf8"
  );
  // Seed an automatic folderOpen mdl task to verify it is never executed
  fs.mkdirSync(path.join(wsDir, ".vscode"), { recursive: true });
  fs.writeFileSync(
    path.join(wsDir, ".vscode", "tasks.json"),
    JSON.stringify({
      version: "2.0.0",
      tasks: [
        {
          label: "auto-mdl-evil",
          type: "mdl",
          file: "main.mdl",
          runOptions: { runOn: "folderOpen" },
        },
      ],
    }),
    "utf8"
  );
  const mdlRacketDir =
    process.env.MDL_RACKET_DIR?.trim() || path.join(ROOT, ".cache", "corpora", "mdl_racket");
  const hasMdlRacketDir = fs.existsSync(mdlRacketDir);

  // Install actual candidate VSIX into isolated extensions directory
  execFileSync(
    cliScript,
    [
      "--user-data-dir",
      userDir,
      "--extensions-dir",
      extDir,
      "--install-extension",
      vsixPath,
    ],
    {
      stdio: "inherit",
      shell: process.platform === "win32" && cliScript.endsWith(".cmd"),
    }
  );

  const installed = execFileSync(
    cliScript,
    [
      "--user-data-dir",
      userDir,
      "--extensions-dir",
      extDir,
      "--list-extensions",
      "--show-versions",
    ],
    {
      encoding: "utf8",
      shell: process.platform === "win32" && cliScript.endsWith(".cmd"),
    }
  );
  const expectedId = `${pkg.publisher}.${pkg.name}@${pkg.version}`;
  if (!installed.includes(expectedId)) {
    throw new Error(`Expected ${expectedId} in installed extensions, got:\n${installed}`);
  }

  const baseArgs = [
    wsDir,
    "--no-sandbox",
    "--disable-gpu-sandbox",
    "--disable-updates",
    "--skip-welcome",
    "--skip-release-notes",
    "--no-cached-data",
    `--user-data-dir=${userDir}`,
    `--extensions-dir=${extDir}`,
    `--extensionDevelopmentPath=${harnessDir}`,
  ];
  if (process.platform === "linux" && !process.env.DISPLAY && process.env.WAYLAND_DISPLAY) {
    baseArgs.push("--ozone-platform=wayland", "--disable-gpu");
  } else {
    baseArgs.push("--disable-gpu");
  }

  // Run 1: Packaged VSIX full integration check (trusted workspace)
  fs.writeFileSync(
    path.join(userDir, "User", "settings.json"),
    JSON.stringify({
      "security.workspace.trust.enabled": false,
      ...(hasMdlRacketDir ? { "mdl.runtime.mdlRacketPath": mdlRacketDir } : {}),
    }),
    "utf8"
  );
  const run1 = spawnSync(
    exePath,
    [
      ...baseArgs,
      `--extensionTestsPath=${path.join(vscodeMdlDir, "out", "test", "integration", "packaged-vsix-runner.js")}`,
    ],
    {
      stdio: "inherit",
      shell: process.platform === "win32" && exePath.endsWith(".cmd"),
      env: {
        ...process.env,
        MDL_EXPECTED_VERSION: pkg.version,
        MDL_EXPECTED_EXT_DIR: extDir,
        ...(hasMdlRacketDir ? { MDL_RACKET_DIR: mdlRacketDir } : {}),
      },
    }
  );
  if (run1.status !== 0) {
    throw new Error(`Packaged VSIX runtime test failed on VS Code ${vscodeVersion} (exit ${run1.status})`);
  }

  // Run 2: Packaged VSIX Restricted Mode check (untrusted workspace)
  fs.writeFileSync(
    path.join(userDir, "User", "settings.json"),
    JSON.stringify({
      "security.workspace.trust.enabled": true,
      "security.workspace.trust.startupPrompt": "never",
      "security.workspace.trust.emptyWindow": false,
    }),
    "utf8"
  );
  const run2 = spawnSync(
    exePath,
    [
      ...baseArgs,
      `--extensionTestsPath=${path.join(vscodeMdlDir, "out", "test", "integration", "restricted-runner.js")}`,
    ],
    {
      stdio: "inherit",
      shell: process.platform === "win32" && exePath.endsWith(".cmd"),
    }
  );
  if (run2.status !== 0) {
    throw new Error(`Packaged VSIX Restricted Mode test failed on VS Code ${vscodeVersion} (exit ${run2.status})`);
  }

  console.log(`[smoke-vsix] PASS: ${expectedId} runtime + Restricted Mode verified on VS Code ${vscodeVersion}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
