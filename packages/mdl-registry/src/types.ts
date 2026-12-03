export type RuntimeStatus =
  | "documented"
  | "implemented-unverified"
  | "partially-verified"
  | "verified"
  | "divergent"
  | "unsupported"
  | "unknown";

export type SubroutineKind = "SUBR" | "FSUBR";
export type EvalBehavior = "evaluate-args" | "unevaluated-fsubr";

export interface ParamSpec {
  name: string;
  kind: "required" | "optional" | "tuple" | "args" | "aux" | "other";
  raw: string;
}

export interface ManualRef {
  section: string;
  url: string;
  sourceLine?: number;
}

export interface RuntimeEvidence {
  status: RuntimeStatus;
  mdlRacketCoverageStatus?: string;
  implementationCandidates: string[];
  issues: string[];
  notes?: string;
}

export interface SubroutineEntry {
  name: string;
  kind: SubroutineKind;
  evalBehavior: EvalBehavior;
  rawSignature: string;
  rawDecl: string;
  params: ParamSpec[];
  minArgs: number;
  maxArgs: number | null;
  returnConstraint: string | null;
  summary: string;
  examples: string[];
  manualRef: ManualRef;
  runtime: RuntimeEvidence;
}

export interface TypeEntry {
  name: string;
  typeprim: string;
  structured: boolean;
  evalNonQuote: boolean;
  applicable: boolean;
  readerFlag: "X" | "B" | "%" | null;
  summary: string;
  manualRef: ManualRef;
  runtime: RuntimeEvidence;
}

export interface MdlRegistry {
  schemaVersion: 1;
  provenance: {
    mdlDocsCommit: string;
    mdlRacketCommit: string;
    appendix2File: string;
    appendix3File: string;
    coverageFile: string;
  };
  manualBaseUrl: string;
  subroutines: Record<string, SubroutineEntry>;
  types: Record<string, TypeEntry>;
}
