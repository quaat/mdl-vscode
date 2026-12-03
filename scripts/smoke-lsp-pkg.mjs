import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const distDir = path.join(ROOT, "dist");
fs.mkdirSync(distDir, { recursive: true });

const pkg = JSON.parse(
  fs.readFileSync(path.join(ROOT, "packages", "mdl-language-server", "package.json"), "utf8")
);
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

execFileSync(
  npmBin,
  ["pack", "--workspace=packages/mdl-language-server", "--pack-destination", distDir],
  { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" }
);

const tgzName = `mdl-tools-language-server-${pkg.version}.tgz`;
const tgzPath = path.join(distDir, tgzName);
if (!fs.existsSync(tgzPath)) {
  throw new Error(`Expected tarball not found: ${tgzPath}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-lsp-smoke-"));
try {
  execFileSync(npmBin, ["install", "--no-save", "--ignore-scripts=false", tgzPath], {
    cwd: tmp,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  const binPath = path.join(
    tmp,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "mdl-language-server.cmd" : "mdl-language-server"
  );

  // External stdio LSP client smoke test without VS Code
  await new Promise((resolve, reject) => {
    const proc = spawn(binPath, ["--stdio"], {
      cwd: tmp,
      stdio: ["pipe", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    let buf = Buffer.alloc(0);
    let stage = 0;

    const send = (obj) => {
      const body = Buffer.from(JSON.stringify(obj), "utf8");
      const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
      proc.stdin.write(Buffer.concat([header, body]));
    };

    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error("Timed out waiting for standalone LSP server"));
    }, 8000);

    proc.stdout.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const he = buf.indexOf("\r\n\r\n");
        if (he === -1) break;
        const header = buf.slice(0, he).toString("ascii");
        const m = header.match(/Content-Length:\s*(\d+)/i);
        if (!m) break;
        const len = Number(m[1]);
        if (buf.length < he + 4 + len) break;
        const msg = JSON.parse(buf.slice(he + 4, he + 4 + len).toString("utf8"));
        buf = buf.slice(he + 4 + len);

        if (msg.id === 1 && stage === 0) {
          stage = 1;
          send({ jsonrpc: "2.0", method: "initialized", params: {} });
          const docUri = pathToFileURL(path.join(tmp, "sample.mdl")).href;
          send({
            jsonrpc: "2.0",
            method: "textDocument/didOpen",
            params: {
              textDocument: {
                uri: docUri,
                languageId: "mdl",
                version: 1,
                text: "<DEFINE ADD1 (X) #DECL ((X) FIX) <+ .X 1>>\n",
              },
            },
          });
          send({
            jsonrpc: "2.0",
            id: 2,
            method: "textDocument/hover",
            params: { textDocument: { uri: docUri }, position: { line: 0, character: 2 } },
          });
        } else if (msg.id === 2 && stage === 1) {
          if (!msg.result?.contents?.value?.includes("DEFINE")) {
            clearTimeout(timer);
            proc.kill();
            reject(new Error(`Unexpected hover result: ${JSON.stringify(msg)}`));
            return;
          }
          stage = 2;
          send({ jsonrpc: "2.0", id: 3, method: "shutdown", params: null });
        } else if (msg.id === 3 && stage === 2) {
          send({ jsonrpc: "2.0", method: "exit", params: null });
          clearTimeout(timer);
        }
      }
    });

    proc.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0 && stage === 2) resolve();
      else reject(new Error(`LSP smoke exited with code ${code} at stage ${stage}`));
    });

    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { processId: process.pid, rootUri: pathToFileURL(tmp).href, capabilities: {} },
    });
  });

  console.log(`[smoke-lsp-pkg] PASS: ${tgzName} installed and verified over stdio LSP`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
