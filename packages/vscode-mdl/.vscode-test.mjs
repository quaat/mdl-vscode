import { defineConfig } from "@vscode/test-cli";

const commonLaunchArgs =
  process.platform === "linux" && !process.env.DISPLAY && process.env.WAYLAND_DISPLAY
    ? ["--ozone-platform=wayland", "--disable-gpu"]
    : ["--disable-gpu"];

export default defineConfig({
  label: "standard",
  files: "out/test/integration/suite.test.js",
  version: process.env.VSCODE_TEST_VERSION || "1.90.2",
  mocha: { ui: "bdd", timeout: 20000 },
  launchArgs: commonLaunchArgs,
});
