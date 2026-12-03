import * as fs from "node:fs";
import * as path from "node:path";
import { MdlRegistry, SubroutineEntry, TypeEntry } from "./types";

export * from "./types";

let cachedRegistry: MdlRegistry | undefined;

export function loadRegistry(): MdlRegistry {
  if (cachedRegistry) return cachedRegistry;
  const candidates = [
    path.resolve(__dirname, "..", "..", "data", "registry.json"),
    path.resolve(__dirname, "..", "data", "registry.json"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      cachedRegistry = JSON.parse(fs.readFileSync(p, "utf8")) as MdlRegistry;
      return cachedRegistry;
    }
  }
  throw new Error("Could not locate @mdl-tools/registry data/registry.json");
}

export function getSubroutine(name: string, reg: MdlRegistry = loadRegistry()): SubroutineEntry | undefined {
  return reg.subroutines[name] ?? reg.subroutines[name.toUpperCase()];
}

export function getType(name: string, reg: MdlRegistry = loadRegistry()): TypeEntry | undefined {
  return reg.types[name] ?? reg.types[name.toUpperCase()];
}
