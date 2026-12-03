import { defineConfig } from "@vscode/test-cli";

export default defineConfig({
  files: "out/test/integration/**/*.test.js",
  version: "1.90.2",
  mocha: {
    ui: "bdd",
    timeout: 20000,
  },
  launchArgs:
    process.platform === "linux" && !process.env.DISPLAY && process.env.WAYLAND_DISPLAY
      ? ["--ozone-platform=wayland", "--disable-gpu"]
      : ["--disable-gpu"],
});
