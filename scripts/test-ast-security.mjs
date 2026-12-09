import assert from "node:assert/strict";
import { scanTypeScriptSource } from "./lib/ast-security-check.mjs";

// Negative cases (must be flagged)
const negativeCases = [
  {
    name: "child_process outside mdl-runtime",
    opts: { allowChildProcess: false, staticOnly: true },
    code: 'import { spawn } from "node:child_process"; void spawn;',
  },
  {
    name: "aliased exec in mdl-runtime",
    opts: { allowChildProcess: true, staticOnly: false },
    code: 'import { exec as runShell } from "node:child_process"; runShell("ls");',
  },
  {
    name: "namespace execSync in mdl-runtime",
    opts: { allowChildProcess: true, staticOnly: false },
    code: 'import * as cp from "child_process"; cp.execSync("ls");',
  },
  {
    name: "dynamic import",
    opts: { allowChildProcess: false, staticOnly: true },
    code: 'export async function load(m: string) { return import(m); }',
  },
  {
    name: "forbidden net module via dynamic import",
    opts: { allowChildProcess: true, staticOnly: false },
    code: 'export async function load() { return import("node:net"); }',
  },
  {
    name: "globalThis.eval",
    opts: { allowChildProcess: false, staticOnly: true },
    code: 'export const x = globalThis.eval("1 + 1");',
  },
  {
    name: "new Function",
    opts: { allowChildProcess: false, staticOnly: true },
    code: 'export const f = new Function("return 1");',
  },
  {
    name: "shell: true option",
    opts: { allowChildProcess: true, staticOnly: false },
    code: 'export const opts = { shell: true };',
  },
  {
    name: "@mdl-tools/runtime imported in static package",
    opts: { allowChildProcess: false, staticOnly: true },
    code: 'import { probeRuntime } from "@mdl-tools/runtime"; void probeRuntime;',
  },
  {
    name: "global.eval",
    opts: { allowChildProcess: false, staticOnly: true },
    code: 'export const x = global.eval("1");',
  },
  {
    name: "bracket notation globalThis['eval']",
    opts: { allowChildProcess: false, staticOnly: true },
    code: 'export const x = globalThis["eval"]("1");',
  },
  {
    name: "destructured require('node:child_process') exec alias",
    opts: { allowChildProcess: true, staticOnly: false },
    code: 'const { exec: run } = require("node:child_process"); run("id");',
  },
  {
    name: "template literal brace in string does not break subsequent scan",
    opts: { allowChildProcess: false, staticOnly: true },
    code: 'const s = `${"}"}`; export const x = eval("1");',
  },
];

for (const c of negativeCases) {
  const findings = scanTypeScriptSource("test.ts", c.code, c.opts);
  assert.ok(findings.length > 0, `Expected AST security finding for: ${c.name}`);
}

// Positive cases (must be allowed)
const positiveCases = [
  {
    name: "RegExp.exec in static package",
    opts: { allowChildProcess: false, staticOnly: true },
    code: 'const re = /foo/; export const m = re.exec("foo");',
  },
  {
    name: "spawn and execFile in mdl-runtime with shell: false",
    opts: { allowChildProcess: true, staticOnly: false },
    code: 'import { spawn, execFile } from "node:child_process"; export { spawn, execFile }; export const opts = { shell: false };',
  },
];

for (const c of positiveCases) {
  const findings = scanTypeScriptSource("test.ts", c.code, c.opts);
  assert.deepStrictEqual(findings, [], `Unexpected finding for ${c.name}: ${JSON.stringify(findings)}`);
}

console.log(`[test-ast-security] PASS: ${negativeCases.length} negative + ${positiveCases.length} positive structural security checks verified`);
