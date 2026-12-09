import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { canonicalizeRootPath, checkPathWithinRoot } from "@mdl-tools/workspace";
import { assertTrustedLocalExecution } from "./config";

export function registerCreateProjectCommand(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("mdl.createProject", async () => {
      if (!assertTrustedLocalExecution()) return;
      const picked = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: "Select Directory for New MDL Project",
      });
      if (!picked || picked.length === 0) return;
      if (picked[0].scheme !== "file") {
        void vscode.window.showErrorMessage("Project creation requires a local filesystem directory.");
        return;
      }
      const targetDir = canonicalizeRootPath(picked[0].fsPath);
      if (!targetDir) {
        void vscode.window.showErrorMessage(`Invalid target directory: ${picked[0].fsPath}`);
        return;
      }

      const filesToCreate: Array<[string, string]> = [
        [
          "mdl.project.json",
          JSON.stringify(
            {
              schemaVersion: 1,
              profile: "mdl-racket",
              sourceRoots: ["src"],
              entryPoints: ["src/main.mdl"],
              execution: {
                entryPoint: "src/main.mdl",
                workingDirectory: ".",
                args: [],
                testPattern: "tests/*.mdl",
              },
              format: { indentSize: 2, useTabs: false },
            },
            null,
            2
          ) + "\n",
        ],
        [
          "src/main.mdl",
          '#lang mdl\n\n<DEFINE GREET (NAME)\n  #DECL ((NAME) STRING)\n  <PRINC "Hello, ">\n  <PRINC .NAME>\n  <PRINC "!">\n  <CRLF>>\n\n<GREET "MDL-Racket">\n',
        ],
        [
          "tests/main.test.mdl",
          '#lang mdl\n\n<DEFINE TEST-ADD ()\n  <COND (<==? <+ 1 2> 3>\n         <PRINC "MDL-TEST-PASS TEST-ADD">\n         <CRLF>\n         T)\n        (T\n         <PRINC "MDL-TEST-FAIL TEST-ADD: expected 3">\n         <CRLF>\n         #FALSE ())>>\n\n<DEFINE TEST-SUB ()\n  <COND (<==? <- 5 2> 3>\n         <PRINC "MDL-TEST-PASS TEST-SUB">\n         <CRLF>\n         T)\n        (T\n         <PRINC "MDL-TEST-FAIL TEST-SUB: expected 3">\n         <CRLF>\n         #FALSE ())>>\n\n<PROG ((R1 <TEST-ADD>) (R2 <TEST-SUB>))\n  <COND (<AND .R1 .R2> T)\n        (T <ERROR TEST-FAILURE "One or more MDL tests failed">)>>\n',
        ],
        [
          "README.md",
          "# MDL Project\n\n## Prerequisites\n\n- Racket with MDL-Racket installed (or `mdl.runtime.mdlRacketPath` configured in user settings).\n\n## Commands\n\n- Run: `racket src/main.mdl`\n- Test: `racket tests/main.test.mdl`\n- Lint: `npx @mdl-tools/lint src/main.mdl`\n- Format: `npx @mdl-tools/formatter --check src/main.mdl`\n",
        ],
      ];

      for (const [rel] of filesToCreate) {
        if (fs.existsSync(path.join(targetDir, rel))) {
          void vscode.window.showErrorMessage(
            `Refusing to overwrite existing file '${rel}' in ${targetDir}.`
          );
          return;
        }
      }
      for (const [rel, content] of filesToCreate) {
        const full = path.join(targetDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        const check = checkPathWithinRoot(targetDir, path.dirname(full));
        if (!check.ok) {
          void vscode.window.showErrorMessage(`Refusing symlinked subdirectory for '${rel}': ${check.reason}`);
          return;
        }
        fs.writeFileSync(full, content, { encoding: "utf8", flag: "wx" });
      }
      void vscode.window.showInformationMessage(`Created MDL project in ${targetDir}.`);
    })
  );
}
