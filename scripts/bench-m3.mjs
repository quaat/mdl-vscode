import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { WorkspaceIndex } = require(
  path.join(ROOT, "packages", "mdl-workspace", "out", "src", "index.js")
);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function measure(name, iterations, fn) {
  for (let i = 0; i < Math.min(3, iterations); i++) fn();
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = process.hrtime.bigint();
    fn();
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  samples.sort((a, b) => a - b);
  return {
    name,
    iterations,
    p50: percentile(samples, 50).toFixed(4),
    p95: percentile(samples, 95).toFixed(4),
    max: samples[samples.length - 1].toFixed(4),
  };
}

// Measure server startup (initialize handshake)
async function measureStartup(serverPath, runs = 5) {
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const t0 = process.hrtime.bigint();
    await new Promise((resolve, reject) => {
      const proc = spawn(process.execPath, [serverPath, "--stdio"], { stdio: ["pipe", "pipe", "pipe"] });
      let buf = Buffer.alloc(0);
      const send = (obj) => {
        const body = Buffer.from(JSON.stringify(obj), "utf8");
        proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
        proc.stdin.write(body);
      };
      proc.stdout.on("data", (c) => {
        buf = Buffer.concat([buf, c]);
        const he = buf.indexOf("\r\n\r\n");
        if (he !== -1) {
          samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
          send({ jsonrpc: "2.0", id: 2, method: "shutdown", params: null });
          send({ jsonrpc: "2.0", method: "exit", params: null });
          proc.kill();
          resolve();
        }
      });
      proc.on("error", reject);
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { processId: process.pid, rootUri: null, capabilities: {} } });
    });
  }
  samples.sort((a, b) => a - b);
  return {
    name: "LSP server startup + initialize (5x)",
    iterations: runs,
    p50: percentile(samples, 50).toFixed(4),
    p95: percentile(samples, 95).toFixed(4),
    max: samples[samples.length - 1].toFixed(4),
  };
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-bench-m3-"));
try {
  // Build a 50-file synthetic workspace (~500 functions)
  for (let i = 0; i < 50; i++) {
    const lines = [];
    if (i > 0) lines.push(`<FLOAD "mod-${i - 1}.mud">`);
    for (let j = 0; j < 10; j++) {
      lines.push(`<DEFINE FN-${i}-${j} (X "AUX" Y) #DECL ((X Y) FIX) <+ .X 1>>`);
    }
    fs.writeFileSync(path.join(tmpDir, `mod-${i}.mud`), lines.join("\n") + "\n", "utf8");
  }

  const ws = new WorkspaceIndex();
  ws.addRoot(tmpDir);
  const initRes = measure("Initial workspace index (50 files / 500 fns)", 5, () => {
    const w = new WorkspaceIndex();
    w.addRoot(tmpDir);
    w.indexRoot(tmpDir);
  });

  ws.indexRoot(tmpDir);
  const targetFile = path.join(tmpDir, "mod-49.mud");
  const targetText = fs.readFileSync(targetFile, "utf8");
  const fnOff = targetText.indexOf("FN-49-0");

  const startupRes = await measureStartup(
    path.join(ROOT, "packages", "mdl-language-server", "dist", "server.js")
  );
  const results = [
    startupRes,
    initRes,
    measure("Incremental updateOverlay (100x)", 100, () =>
      ws.updateOverlay(targetFile, targetText, 2)
    ),
    measure("Hover lookup (200x)", 200, () => ws.getHover(targetFile, fnOff)),
    measure("Completion lookup (200x)", 200, () => ws.getCompletions(targetFile, targetText.length - 5)),
    measure("Definition lookup (200x)", 200, () => ws.findDefinitions(targetFile, fnOff)),
    measure("References lookup (50x)", 50, () => ws.findReferences(targetFile, fnOff, true)),
    measure("Semantic tokens (100x)", 100, () => ws.getSemanticTokens(targetFile)),
    measure("Diagnostics (100x)", 100, () => ws.getWorkspaceDiagnostics(targetFile)),
  ];

  const mem = process.memoryUsage();
  const cpus = os.cpus();
  const lines = [
    "# M3 Performance & Memory Measurements",
    "",
    `- **Node.js**: \`${process.version}\``,
    `- **Platform**: \`${process.platform}/${process.arch}\``,
    `- **CPU**: \`${cpus[0]?.model ?? "unknown"}\` (${cpus.length} logical cores)`,
    `- **System Memory**: \`${(os.totalmem() / 1024 ** 3).toFixed(1)} GiB\``,
    `- **Workload**: 50 MDL files, 500 functions, 49 FLOAD edges`,
    `- **Peak RSS**: \`${(mem.rss / 1024 ** 2).toFixed(1)} MiB\` · **Heap Used**: \`${(mem.heapUsed / 1024 ** 2).toFixed(1)} MiB\``,
    "",
    "| Operation | Iterations | p50 (ms) | p95 (ms) | max (ms) |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...results.map((r) => `| ${r.name} | ${r.iterations} | ${r.p50} | ${r.p95} | ${r.max} |`),
    "",
  ];

  const outPath = path.join(ROOT, "docs", "evidence", "M3", "PERFORMANCE.md");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join("\n"), "utf8");
  console.log(lines.join("\n"));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
