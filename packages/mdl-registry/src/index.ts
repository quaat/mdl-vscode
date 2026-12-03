import registryData from "../data/registry.json";
import { MdlRegistry, SubroutineEntry, TypeEntry } from "./types";

export * from "./types";

export function loadRegistry(): MdlRegistry {
  return registryData as unknown as MdlRegistry;
}

export function getSubroutine(name: string, reg: MdlRegistry = loadRegistry()): SubroutineEntry | undefined {
  return reg.subroutines[name] ?? reg.subroutines[name.toUpperCase()];
}

export function getType(name: string, reg: MdlRegistry = loadRegistry()): TypeEntry | undefined {
  return reg.types[name] ?? reg.types[name.toUpperCase()];
}
