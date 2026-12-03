import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { getSubroutine, getType, loadRegistry } from "../src/index";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");

describe("@mdl-tools/registry (M2A)", () => {
  it("accounts for all Appendix 2 subroutines and Appendix 3 predefined types", () => {
    const reg = loadRegistry();
    assert.strictEqual(reg.schemaVersion, 1);
    const subNames = Object.keys(reg.subroutines);
    const typeNames = Object.keys(reg.types);
    assert.strictEqual(subNames.length, 275);
    assert.ok(typeNames.length >= 45);

    const def = getSubroutine("DEFINE", reg);
    assert.strictEqual(def?.kind, "FSUBR");
    assert.strictEqual(def?.evalBehavior, "unevaluated-fsubr");

    const plus = getSubroutine("+", reg);
    assert.strictEqual(plus?.kind, "SUBR");
    assert.strictEqual(plus?.minArgs, 0);
    assert.strictEqual(plus?.maxArgs, null);

    // Applicable non-function types
    assert.strictEqual(getType("FIX", reg)?.applicable, true);
    assert.strictEqual(getType("OFFSET", reg)?.applicable, true);
    assert.strictEqual(getType("FUNCTION", reg)?.applicable, true);
    assert.strictEqual(getType("STRING", reg)?.applicable, false);
  });

  it("matches freshly generated registry.json (freshness & schema check)", async function () {
    const app2 = path.join(REPO_ROOT, ".cache", "corpora", "mdl_docs", "docs", "appendix-2-predefined-subroutines.md");
    if (!fs.existsSync(app2)) {
      if (process.env.MDL_CI_STRICT === "1") {
        assert.fail("mdl_docs missing in strict mode");
      }
      this.skip();
      return;
    }
    const modUrl = pathToFileURL(path.join(REPO_ROOT, "scripts", "build-registry.mjs")).href;
    const mod = await import(modUrl);
    const fresh = mod.generateRegistry(REPO_ROOT);
    const committed = loadRegistry();
    assert.deepStrictEqual(fresh, committed);
  });
});
