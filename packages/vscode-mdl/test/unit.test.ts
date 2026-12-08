import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { parse } from "@mdl-tools/syntax";
import { ManualIndex, resolveManualTargets, validateManualBaseUrl } from "../src/manual-lookup";

const PKG_ROOT = path.resolve(__dirname, "..", "..");
const REPO_ROOT = path.resolve(PKG_ROOT, "..", "..");

describe("vscode-mdl Unit, Snippets, Manual Index, and Security Tests", () => {
  it("resolves manual targets for exact, prefixed, trailer-qualified, and lowercase names", () => {
    const index: ManualIndex = JSON.parse(
      fs.readFileSync(path.join(PKG_ROOT, "data", "manual-index.json"), "utf8")
    );

    const def = resolveManualTargets("DEFINE", index);
    assert.strictEqual(def.key, "DEFINE");
    assert.ok(def.primary.length >= 1);

    const aux = resolveManualTargets('"AUX"', index);
    assert.strictEqual(aux.key, '"AUX"');
    assert.ok(aux.primary.length >= 1);

    const gvalDefine = resolveManualTargets(",define!-WORDS", index);
    assert.strictEqual(gvalDefine.key, "DEFINE");
    assert.ok(gvalDefine.primary.length >= 1);

    // Prototype-property atom names must not throw or match Object.prototype
    for (const proto of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      const res = resolveManualTargets(proto, index);
      assert.deepStrictEqual(res, { primary: [], secondary: [] });
    }
  });

  it("validates every anchor in manual-index.json against pinned mdl_docs headings", function () {
    const docsDir = path.join(REPO_ROOT, ".cache", "corpora", "mdl_docs", "docs");
    if (!fs.existsSync(docsDir)) {
      if (process.env.MDL_CI_STRICT === "1") {
        assert.fail("mdl_docs corpus is missing in MDL_CI_STRICT=1 mode");
      }
      this.skip();
      return;
    }

    const slugify = (heading: string): string =>
      heading
        .toLowerCase()
        .replace(/[^\w\s-]/g, "")
        .replace(/\s/g, "-");

    const slugifyCollapsed = (heading: string): string =>
      heading
        .toLowerCase()
        .replace(/[^\w\s-]/g, "")
        .trim()
        .replace(/[-\s]+/g, "-");

    const anchorsByFile = new Map<string, Set<string>>();
    for (const file of fs.readdirSync(docsDir)) {
      if (!file.endsWith(".md")) continue;
      const slug = file.replace(/\.md$/, "");
      const set = new Set<string>();
      const counts = new Map<string, number>();
      for (const line of fs.readFileSync(path.join(docsDir, file), "utf8").split(/\r?\n/)) {
        const m = line.match(/^#+\s+(.+)$/);
        if (!m) continue;
        for (const base of [slugify(m[1]), slugifyCollapsed(m[1])]) {
          const n = counts.get(base) ?? 0;
          counts.set(base, n + 1);
          set.add(n === 0 ? base : `${base}-${n}`);
          set.add(base);
        }
      }
      anchorsByFile.set(slug, set);
    }

    const index: ManualIndex = JSON.parse(
      fs.readFileSync(path.join(PKG_ROOT, "data", "manual-index.json"), "utf8")
    );

    // Verify known anchor from manual §7.6.6
    assert.ok(
      anchorsByFile.get("07-structured-objects")?.has("766-string-the-primtype-and-character-1")
    );

    let checked = 0;
    for (const [name, entry] of Object.entries(index.entries)) {
      for (const ref of [...entry.primary, ...entry.secondary]) {
        const [pagePart, anchor] = ref.url.split("#");
        const page = pagePart.replace(/\/$/, "") || "index";
        if (anchor) {
          const valid = anchorsByFile.get(page)?.has(anchor);
          assert.ok(valid, `Broken manual anchor for ${name}: ${ref.url}`);
        }
        checked += 1;
      }
    }
    assert.ok(checked > 400);
  });

  it("parses all snippet bodies (with placeholders replaced) with zero diagnostics", () => {
    const raw = fs.readFileSync(
      path.join(PKG_ROOT, "snippets", "mdl.code-snippets"),
      "utf8"
    );
    const snippets = JSON.parse(raw) as Record<string, { body: string[]; description: string }>;
    const names = Object.keys(snippets);
    assert.ok(names.length >= 14);

    for (const name of names) {
      const s = snippets[name];
      assert.ok(s.description.includes("§"), `Snippet ${name} missing manual § reference`);
      const text = s.body
        .join("\n")
        .replace(/\$\{\d+:([^}]+)\}/g, "$1")
        .replace(/\$\d+/g, "X");
      const doc = parse(text);
      assert.deepStrictEqual(
        doc.diagnostics,
        [],
        `Snippet ${name} failed to parse cleanly: ${JSON.stringify(doc.diagnostics)}`
      );
    }
  });

  it("security: bundled dist/extension.js and dist/server.js contain no forbidden Node/eval APIs and manifest supports untrustedWorkspaces", () => {
    const forbidden = [
      /\bchild_process\b/,
      /require\(["']vm["']\)/,
      /\beval\s*\(/,
      /\bnew\s+Function\b/,
      /\bworker_threads\b/,
      /require\(["'](?:node:)?(?:http|https|net|dgram|tls|dns)["']\)/,
    ];

    // Scan all first-party package sources (mdl-syntax, mdl-registry, mdl-analysis, mdl-workspace, mdl-formatter, mdl-lint, mdl-language-server, vscode-mdl)
    const firstPartyDirs = [
      path.join(REPO_ROOT, "packages", "mdl-syntax", "src"),
      path.join(REPO_ROOT, "packages", "mdl-registry", "src"),
      path.join(REPO_ROOT, "packages", "mdl-analysis", "src"),
      path.join(REPO_ROOT, "packages", "mdl-workspace", "src"),
      path.join(REPO_ROOT, "packages", "mdl-formatter", "src"),
      path.join(REPO_ROOT, "packages", "mdl-lint", "src"),
      path.join(REPO_ROOT, "packages", "mdl-language-server", "src"),
      path.join(REPO_ROOT, "packages", "mdl-debug-adapter", "src"),
      path.join(PKG_ROOT, "src"),
    ];
    for (const dir of firstPartyDirs) {
      const stack = [dir];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
          const full = path.join(cur, entry.name);
          if (entry.isDirectory()) {
            stack.push(full);
          } else if (entry.isFile() && entry.name.endsWith(".ts")) {
            const src = fs.readFileSync(full, "utf8");
            for (const re of forbidden) {
              assert.strictEqual(re.test(src), false, `Forbidden API pattern ${re} found in ${full}`);
            }
          }
        }
      }
    }

    // Bundled extension.js and server.js must not contain vm, eval, new Function, worker_threads, or http/https/dgram/tls/dns
    const bundleForbidden = [
      /require\(["']vm["']\)/,
      /\beval\s*\(/,
      /\bnew\s+Function\b/,
      /\bworker_threads\b/,
      /require\(["'](?:node:)?(?:http|https|dgram|tls|dns)["']\)/,
    ];
    for (const rel of ["dist/extension.js", "dist/server.js", "dist/debugAdapter.js"]) {
      const bundle = fs.readFileSync(path.join(PKG_ROOT, rel), "utf8");
      for (const re of bundleForbidden) {
        assert.strictEqual(re.test(bundle), false, `Forbidden API pattern ${re} found in ${rel}`);
      }
    }

    const pkg = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8"));
    assert.strictEqual(pkg.capabilities?.untrustedWorkspaces?.supported, "limited");
    assert.strictEqual(pkg.capabilities?.virtualWorkspaces?.supported, "limited");
    assert.deepStrictEqual(pkg.capabilities?.untrustedWorkspaces?.restrictedConfigurations, [
      "mdl.runtime.racketPath",
      "mdl.runtime.mdlRacketPath",
    ]);
  });

  it("validates documentation base URLs (allows http/https, rejects file/javascript/command)", () => {
    assert.strictEqual(
      validateManualBaseUrl("https://mdl-language.readthedocs.io/en/latest"),
      "https://mdl-language.readthedocs.io/en/latest/"
    );
    assert.strictEqual(validateManualBaseUrl("file:///etc/passwd"), undefined);
    assert.strictEqual(validateManualBaseUrl("javascript:alert(1)"), undefined);
    assert.strictEqual(validateManualBaseUrl("command:workbench.action.terminal.new"), undefined);
    assert.strictEqual(validateManualBaseUrl("not-a-url"), undefined);
  });
});
