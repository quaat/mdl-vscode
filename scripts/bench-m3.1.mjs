import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const { WorkspaceIndex } = require(path.join(ROOT, "packages/mdl-workspace/out/src/index.js"));
const { loadRegistry } = require(path.join(ROOT, "packages/mdl-registry/out/src/index.js"));
const { analyzeDocument } = require(path.join(ROOT, "packages/mdl-analysis/out/src/index.js"));

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function measureRuns(fn, iterations) {
  const times = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn(i);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return {
    p50: Number(percentile(times, 50).toFixed(2)),
    p95: Number(percentile(times, 95).toFixed(2)),
    max: Number(times[times.length - 1].toFixed(2)),
  };
}

const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mdl-bench-m31-")));
const registry = loadRegistry();
let peakRssBytes = process.memoryUsage().rss;
const trackRss = () => {
  const r = process.memoryUsage().rss;
  if (r > peakRssBytes) peakRssBytes = r;
};

const results = [];

try {
  // 1. Small normal project (10 files)
  const smallDir = path.join(tmpDir, "small");
  fs.mkdirSync(smallDir, { recursive: true });
  for (let i = 0; i < 10; i++) {
    fs.writeFileSync(
      path.join(smallDir, `f${i}.mdl`),
      `<DEFINE FN-${i} (X "AUX" Y) #DECL ((X) FIX) <SET Y <+ .X ${i}>> .Y>\n`,
      "utf8"
    );
  }
  const smallStats = measureRuns(() => {
    const idx = new WorkspaceIndex(registry);
    idx.addRoot(smallDir);
    idx.indexRoot(smallDir);
    trackRss();
  }, 10);
  results.push({ workload: "1. Small project (10 files)", ...smallStats, budgetP95Ms: 100 });

  // 2. Pinned Zork corpus
  const zorkDir = path.join(ROOT, ".cache/corpora/mdlzork/mdlzork_771212/patched_confusion");
  if (fs.existsSync(zorkDir)) {
    const zorkStats = measureRuns(() => {
      const idx = new WorkspaceIndex(registry);
      idx.addRoot(zorkDir);
      idx.indexRoot(zorkDir);
      trackRss();
    }, 5);
    results.push({ workload: "2. Pinned Zork corpus", ...zorkStats, budgetP95Ms: 1000 });
  }

  // 3. Pinned mdl-websrv corpus
  const websrvDir = path.join(ROOT, ".cache/corpora/mdl_websrv");
  if (fs.existsSync(websrvDir)) {
    const webStats = measureRuns(() => {
      const idx = new WorkspaceIndex(registry);
      idx.addRoot(websrvDir);
      idx.indexRoot(websrvDir);
      trackRss();
    }, 5);
    results.push({ workload: "3. Pinned mdl-websrv corpus", ...webStats, budgetP95Ms: 500 });
  }

  // 4. Synthetic 500-file project
  const syn500Dir = path.join(tmpDir, "syn500");
  fs.mkdirSync(syn500Dir, { recursive: true });
  for (let i = 0; i < 500; i++) {
    fs.writeFileSync(
      path.join(syn500Dir, `m${i}.mdl`),
      `<DEFINE MOD-${i} (A B) #DECL ((A B) FIX) <+ .A .B ${i}>>\n<MOD-${i} 1 2>\n`,
      "utf8"
    );
  }
  const s500Stats = measureRuns(() => {
    const idx = new WorkspaceIndex(registry);
    idx.addRoot(syn500Dir);
    idx.indexRoot(syn500Dir);
    trackRss();
  }, 5);
  results.push({ workload: "4. Synthetic 500-file project", ...s500Stats, budgetP95Ms: 2500 });

  // 5. Synthetic 2,000-file project
  const syn2000Dir = path.join(tmpDir, "syn2000");
  fs.mkdirSync(syn2000Dir, { recursive: true });
  for (let i = 0; i < 2000; i++) {
    fs.writeFileSync(
      path.join(syn2000Dir, `m${i}.mdl`),
      `<DEFINE M-${i} (X) .X>\n`,
      "utf8"
    );
  }
  const s2000Stats = measureRuns(() => {
    const idx = new WorkspaceIndex(registry);
    idx.addRoot(syn2000Dir);
    idx.indexRoot(syn2000Dir);
    trackRss();
  }, 3);
  results.push({ workload: "5. Synthetic 2,000-file project", ...s2000Stats, budgetP95Ms: 8000 });

  // 6. Large individual file (~2.5 MiB)
  const largeSrc = "<DEFINE F (X) #DECL ((X) FIX) <+ .X 1>>\n".repeat(65000);
  const largeStats = measureRuns(() => {
    analyzeDocument(largeSrc, undefined, registry);
    trackRss();
    if (typeof globalThis.gc === "function") globalThis.gc();
  }, 5);
  results.push({ workload: "6. Large file (~2.5 MiB)", ...largeStats, budgetP95Ms: 2500 });

  // 7. Deeply nested & malformed source (adversarial)
  const nestedSrc = "<".repeat(5000) + ">".repeat(2500) + ' "unterminated';
  const nestedStats = measureRuns(() => {
    analyzeDocument(nestedSrc, undefined, registry);
    trackRss();
  }, 10);
  results.push({ workload: "7. Adversarial nested/malformed", ...nestedStats, budgetP95Ms: 100 });

  // 8. Repeated create/update/delete + multi-root + memory retention
  const mr1 = path.join(tmpDir, "mr1");
  const mr2 = path.join(tmpDir, "mr2");
  fs.mkdirSync(mr1, { recursive: true });
  fs.mkdirSync(mr2, { recursive: true });
  const lifecycleIdx = new WorkspaceIndex(registry);
  lifecycleIdx.addRoot(mr1);
  lifecycleIdx.addRoot(mr2);
  const churnStats = measureRuns((i) => {
    const fp = path.join(mr1, `churn-${i % 20}.mdl`);
    fs.writeFileSync(fp, `<DEFINE C-${i} (X) .X>\n`, "utf8");
    lifecycleIdx.upsertDiskFile(fp);
    lifecycleIdx.openOverlay(fp, `<DEFINE C-${i} (X) <+ .X 1>>\n`, i + 1);
    lifecycleIdx.closeOverlay(fp);
    fs.unlinkSync(fp);
    lifecycleIdx.removeFile(fp);
    trackRss();
  }, 50);
  results.push({ workload: "8. Lifecycle churn + multi-root", ...churnStats, budgetP95Ms: 50 });

  lifecycleIdx.removeRoot(mr1);
  lifecycleIdx.removeRoot(mr2);
  const postStats = lifecycleIdx.getStats();
  if (postStats.files !== 0) {
    throw new Error(`Memory retention check failed: expected 0 files after removeRoot, got ${postStats.files}`);
  }
  if (typeof globalThis.gc === "function") {
    globalThis.gc();
  }

  const peakRssMiB = Number((peakRssBytes / (1024 * 1024)).toFixed(1));
  const heapMiB = Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(1));

  console.log(JSON.stringify({ results, peakRssMiB, heapUsedAfterCleanupMiB: heapMiB }, null, 2));

  for (const r of results) {
    if (r.p95 > r.budgetP95Ms) {
      throw new Error(`Budget exceeded for ${r.workload}: p95=${r.p95}ms > ${r.budgetP95Ms}ms`);
    }
  }
  if (peakRssMiB > 768) {
    throw new Error(`Peak RSS budget exceeded: ${peakRssMiB} MiB > 768 MiB`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
