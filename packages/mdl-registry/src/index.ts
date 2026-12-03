import registryData from "../data/registry.json";
import { MdlRegistry, SubroutineEntry, TypeEntry } from "./types";

export * from "./types";

const hasOwn = Object.prototype.hasOwnProperty;

export function loadRegistry(): MdlRegistry {
  return registryData as unknown as MdlRegistry;
}

/**
 * Strictly case-sensitive, prototype-safe subroutine lookup.
 * Returns undefined for non-exact-case names (e.g. "define" !== "DEFINE")
 * and Object.prototype keys (e.g. "constructor", "toString").
 */
export function getSubroutine(
  name: string,
  reg: MdlRegistry = loadRegistry()
): SubroutineEntry | undefined {
  if (!reg || typeof reg !== "object" || !reg.subroutines || typeof reg.subroutines !== "object") {
    return undefined;
  }
  if (!hasOwn.call(reg.subroutines, name)) {
    return undefined;
  }
  return reg.subroutines[name];
}

/**
 * Strictly case-sensitive, prototype-safe predefined type lookup.
 */
export function getType(
  name: string,
  reg: MdlRegistry = loadRegistry()
): TypeEntry | undefined {
  if (!reg || typeof reg !== "object" || !reg.types || typeof reg.types !== "object") {
    return undefined;
  }
  if (!hasOwn.call(reg.types, name)) {
    return undefined;
  }
  return reg.types[name];
}

/**
 * Explicit case-insensitive search for documentation/completion convenience only.
 * Never use for semantic resolution or diagnostic checks.
 */
export function findSubroutinesCaseInsensitive(
  query: string,
  reg: MdlRegistry = loadRegistry()
): SubroutineEntry[] {
  if (!reg || typeof reg !== "object" || !reg.subroutines || typeof reg.subroutines !== "object") {
    return [];
  }
  const q = query.toUpperCase();
  const out: SubroutineEntry[] = [];
  for (const key of Object.keys(reg.subroutines)) {
    if (key.toUpperCase() === q) {
      out.push(reg.subroutines[key]);
    }
  }
  return out;
}

/**
 * Explicit case-insensitive type search for documentation/completion convenience only.
 */
export function findTypesCaseInsensitive(
  query: string,
  reg: MdlRegistry = loadRegistry()
): TypeEntry[] {
  if (!reg || typeof reg !== "object" || !reg.types || typeof reg.types !== "object") {
    return [];
  }
  const q = query.toUpperCase();
  const out: TypeEntry[] = [];
  for (const key of Object.keys(reg.types)) {
    if (key.toUpperCase() === q) {
      out.push(reg.types[key]);
    }
  }
  return out;
}
