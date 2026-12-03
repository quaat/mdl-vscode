import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "@mdl-tools/syntax";
import {
  findSubroutinesCaseInsensitive,
  findTypesCaseInsensitive,
  getSubroutine,
  getType,
  loadRegistry,
} from "../src/index";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");

describe("@mdl-tools/registry (M2A / M2.1)", () => {
  it("accounts for all Appendix 2 subroutines and Appendix 3 predefined types (schema v2)", () => {
    const reg = loadRegistry();
    assert.strictEqual(reg.schemaVersion, 2);
    const subNames = Object.keys(reg.subroutines);
    const typeNames = Object.keys(reg.types);
    assert.strictEqual(subNames.length, 275);
    assert.ok(typeNames.length >= 45);

    const def = getSubroutine("DEFINE", reg);
    assert.strictEqual(def?.kind, "FSUBR");
    assert.strictEqual(def?.evalBehavior, "unevaluated-fsubr");
    assert.strictEqual(def?.metadataVerification, "verified");

    // Audited Appendix 2 FSUBR vs SUBR classifications
    assert.strictEqual(getSubroutine("STACKFORM", reg)?.kind, "FSUBR");
    assert.strictEqual(getSubroutine("GO", reg)?.kind, "SUBR");
    assert.strictEqual(getSubroutine("MANIFEST", reg)?.kind, "SUBR");

    const plus = getSubroutine("+", reg);
    assert.strictEqual(plus?.kind, "SUBR");
    assert.strictEqual(plus?.minArgs, 0);
    assert.strictEqual(plus?.maxArgs, null);
    assert.strictEqual(plus?.arityVerification, "verified");

    // Applicable non-function types
    assert.strictEqual(getType("FIX", reg)?.applicable, true);
    assert.strictEqual(getType("OFFSET", reg)?.applicable, true);
    assert.strictEqual(getType("FUNCTION", reg)?.applicable, true);
    assert.strictEqual(getType("STRING", reg)?.applicable, false);
  });

  it("enforces strictly case-sensitive and prototype-safe lookups", () => {
    const reg = loadRegistry();

    assert.ok(getSubroutine("DEFINE", reg));
    assert.strictEqual(getSubroutine("define", reg), undefined);
    assert.strictEqual(getSubroutine("Define", reg), undefined);

    assert.ok(getType("FIX", reg));
    assert.strictEqual(getType("fix", reg), undefined);
    assert.strictEqual(getType("Fix", reg), undefined);

    for (const protoKey of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      assert.strictEqual(getSubroutine(protoKey, reg), undefined);
      assert.strictEqual(getType(protoKey, reg), undefined);
    }

    // Explicit case-insensitive convenience helpers
    assert.strictEqual(findSubroutinesCaseInsensitive("define", reg)[0]?.name, "DEFINE");
    assert.strictEqual(findTypesCaseInsensitive("fix", reg)[0]?.name, "FIX");
  });

  it("validates curated examples parse cleanly and every entry has valid verification metadata", () => {
    const reg = loadRegistry();
    const validMeta = new Set(["verified", "heuristic", "ambiguous", "unverified"]);
    const validArity = new Set(["verified", "heuristic", "ambiguous"]);
    let curatedCount = 0;

    for (const subr of Object.values(reg.subroutines)) {
      assert.ok(validMeta.has(subr.metadataVerification), `Invalid metadataVerification on ${subr.name}`);
      assert.ok(validArity.has(subr.arityVerification), `Invalid arityVerification on ${subr.name}`);
      if (subr.examples.length > 0) {
        curatedCount += 1;
        for (const ex of subr.examples) {
          const doc = parse(ex);
          assert.deepStrictEqual(doc.diagnostics, [], `Example for ${subr.name} failed to parse: ${ex}`);
        }
      }
    }
    assert.ok(curatedCount >= 40, `Expected >= 40 curated subroutine entries, got ${curatedCount}`);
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
