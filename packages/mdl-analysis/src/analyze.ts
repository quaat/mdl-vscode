import { getSubroutine, loadRegistry, MdlRegistry } from "@mdl-tools/registry";
import {
  AtomToken,
  CstNode,
  DiagnosticCertainty,
  DiagnosticSeverity,
  DocumentNode,
  HARD_MAX_DIAGNOSTICS,
  LineIndex,
  parse,
} from "@mdl-tools/syntax";
import { AnalysisConfig, DEFAULT_ANALYSIS_CONFIG, RuleSeverity } from "./config";

export type EvalContext =
  | "evaluated"
  | "quoted-data"
  | "param-spec"
  | "decl-syntax"
  | "function-body"
  | "fsubr-arg"
  | "macro-body"
  | "read-time"
  | "unknown";

export interface ParamDetail {
  name: string;
  rawSpelling: string;
  pname: string;
  trailers: string[];
  kind: "required" | "optional" | "tuple" | "args" | "aux" | "quoted" | "other";
  start: number;
  end: number;
}

export interface SymbolDef {
  name: string;
  rawSpelling: string;
  pname: string;
  trailers: string[];
  kind: "function" | "macro" | "global" | "local" | "type";
  start: number;
  end: number;
  params?: string[];
  paramDetails?: ParamDetail[];
  regionId?: number;
  isManifest?: boolean;
  certainty: DiagnosticCertainty;
}

export interface BindingRegion {
  id: number;
  kind: "DEFINE" | "DEFMAC" | "FUNCTION" | "PROG" | "REPEAT" | "BIND";
  start: number;
  end: number;
  parentId?: number;
  activationName?: string;
  params: ParamDetail[];
}

export type OccurrenceRole =
  | "definition"
  | "declaration"
  | "assignment-global"
  | "assignment-local"
  | "invocation"
  | "local-ref"
  | "global-ref"
  | "type-ref"
  | "param"
  | "quoted-atom";

export interface AtomOccurrence {
  pname: string;
  rawSpelling: string;
  trailers: string[];
  identityKey: string;
  role: OccurrenceRole;
  evalContext: EvalContext;
  regionId?: number;
  start: number;
  end: number;
}

export interface FloadCall {
  start: number;
  end: number;
  literalPath?: string;
  isConditional: boolean;
  isDynamic: boolean;
}

export interface DocumentIndex {
  occurrences: AtomOccurrence[];
  bindingRegions: BindingRegion[];
  floadCalls: FloadCall[];
  redefinedNames: string[];
  hasTypeCustomization: boolean;
}

export interface AnalysisDiagnostic {
  code: string;
  message: string;
  start: number;
  end: number;
  severity: DiagnosticSeverity;
  certainty: DiagnosticCertainty;
}

export interface AnalysisResult {
  doc: DocumentNode;
  lineIndex: LineIndex;
  config: AnalysisConfig;
  symbols: SymbolDef[];
  diagnostics: AnalysisDiagnostic[];
  hasReadTimeEvaluation: boolean;
  readerUncertain: boolean;
  documentIndex: DocumentIndex;
}

const hasOwn = Object.prototype.hasOwnProperty;

const VALID_ARG_MODIFIERS = new Set([
  '"AUX"',
  '"EXTRA"',
  '"OPTIONAL"',
  '"OPT"',
  '"ARGS"',
  '"TUPLE"',
  '"NAME"',
  '"ACT"',
  '"BIND"',
  '"CALL"',
  '"QUOTE"',
  '"VALUE"',
]);

const READER_CUSTOMIZATION_ATOMS = new Set(["READ-TABLE", "PARSE-TABLE"]);
const TYPE_CUSTOMIZATION_ATOMS = new Set(["EVALTYPE", "APPLYTYPE"]);
const CONDITIONAL_FORMS = new Set(["COND", "AND", "OR"]);

function nonTriviaChildren(node: CstNode): CstNode[] {
  return node.children.filter((c) => c.kind !== "Comment" && c.kind !== "LangLine");
}

function atomInfo(node: CstNode): AtomToken | undefined {
  if (node.kind === "Atom" && node.token?.kind === "atom") {
    return node.token;
  }
  return undefined;
}

function resolveOverride(code: string, config: AnalysisConfig): RuleSeverity | undefined {
  if (config.rules && hasOwn.call(config.rules, code)) return config.rules[code];
  if (config.styleRules && hasOwn.call(config.styleRules, code)) return config.styleRules[code];
  return undefined;
}

function isRootOrUnqualified(atom: AtomToken): boolean {
  return (
    atom.trailers.length === 0 ||
    (atom.trailers.length === 1 && atom.trailers[0] === "")
  );
}

export function atomIdentityKey(atom: { pname: string; trailers: string[] }): string {
  return atom.trailers.length === 0
    ? atom.pname
    : `${atom.pname}!-${atom.trailers.join("!-")}`;
}

function isEvaluatedContext(ctx: EvalContext): boolean {
  return ctx === "evaluated" || ctx === "function-body" || ctx === "macro-body";
}

function normalizeRegistry(registry: MdlRegistry | undefined): MdlRegistry {
  if (!registry || typeof registry !== "object") {
    return {
      schemaVersion: 2,
      provenance: {
        mdlDocsCommit: "",
        mdlRacketCommit: "",
        appendix2File: "",
        appendix3File: "",
        coverageFile: "",
      },
      manualBaseUrl: "",
      subroutines: {},
      types: {},
    };
  }
  return registry;
}

export function analyzeDocument(
  text: string,
  config: AnalysisConfig = DEFAULT_ANALYSIS_CONFIG,
  registry: MdlRegistry = loadRegistry()
): AnalysisResult {
  const safeRegistry = normalizeRegistry(registry);
  const doc = parse(text, config.maxFileSize ? { maxFileSize: config.maxFileSize } : {});
  const lineIndex = new LineIndex(text);
  const symbols: SymbolDef[] = [];
  const rawDiagnostics: AnalysisDiagnostic[] = [...doc.diagnostics];
  const occurrences: AtomOccurrence[] = [];
  const bindingRegions: BindingRegion[] = [];
  const floadCalls: FloadCall[] = [];
  const redefinedNames = new Set<string>();
  let hasTypeCustomization = false;
  const deferredArityChecks: Array<{ headName: string; diag: AnalysisDiagnostic }> = [];
  const deferredLitHeadChecks: AnalysisDiagnostic[] = [];

  const emptyIndex: DocumentIndex = {
    occurrences,
    bindingRegions,
    floadCalls,
    redefinedNames: [],
    hasTypeCustomization: false,
  };

  if (doc.tooLarge) {
    return {
      doc,
      lineIndex,
      config,
      symbols,
      diagnostics: rawDiagnostics,
      hasReadTimeEvaluation: false,
      readerUncertain: false,
      documentIndex: emptyIndex,
    };
  }

  let readerUncertain = false;

  const pushDiag = (d: AnalysisDiagnostic): void => {
    if (rawDiagnostics.length >= HARD_MAX_DIAGNOSTICS) return;
    if (readerUncertain && d.severity === "error" && !d.code.startsWith("MDL-SYN-")) {
      rawDiagnostics.push({ ...d, severity: "warning", certainty: "likely" });
    } else {
      rawDiagnostics.push(d);
    }
  };

  const recordOccurrence = (
    atom: AtomToken,
    role: OccurrenceRole,
    evalContext: EvalContext,
    regionId?: number
  ): void => {
    occurrences.push({
      pname: atom.pname,
      rawSpelling: atom.text,
      trailers: atom.trailers,
      identityKey: atomIdentityKey(atom),
      role,
      evalContext,
      regionId,
      start: atom.start,
      end: atom.end,
    });
  };

  interface WalkFrame {
    node: CstNode;
    ctx: EvalContext;
    regionId?: number;
    inConditional?: boolean;
  }

  const stack: WalkFrame[] = [];
  for (let i = doc.children.length - 1; i >= 0; i--) {
    stack.push({ node: doc.children[i], ctx: "evaluated", inConditional: false });
  }

  const inspectParamList = (
    listNode: CstNode,
    regionId: number
  ): { params: string[]; paramDetails: ParamDetail[] } => {
    const params: string[] = [];
    const paramDetails: ParamDetail[] = [];
    if (listNode.kind !== "List") {
      pushDiag({
        code: "MDL-SEM-001",
        message: "Expected parameter LIST in function/binding form.",
        start: listNode.start,
        end: listNode.end,
        severity: "error",
        certainty: "proven",
      });
      return { params, paramDetails };
    }
    const seen = new Set<string>();
    let mode: ParamDetail["kind"] = "required";
    for (const item of nonTriviaChildren(listNode)) {
      if (item.kind === "String") {
        const raw = item.token?.text ?? "";
        if (!VALID_ARG_MODIFIERS.has(raw)) {
          pushDiag({
            code: "MDL-SEM-003",
            message: `Unknown argument-list modifier ${raw}.`,
            start: item.start,
            end: item.end,
            severity: "warning",
            certainty: "proven",
          });
        } else {
          if (raw === '"OPTIONAL"' || raw === '"OPT"') mode = "optional";
          else if (raw === '"TUPLE"') mode = "tuple";
          else if (raw === '"ARGS"') mode = "args";
          else if (raw === '"AUX"' || raw === '"EXTRA"') mode = "aux";
          else if (raw === '"QUOTE"') mode = "quoted";
          else mode = "other";
        }
        continue;
      }
      let paramAtom: AtomToken | undefined;
      let defaultExpr: CstNode | undefined;
      let itemMode: ParamDetail["kind"] = mode;
      if (item.kind === "Atom") {
        paramAtom = atomInfo(item);
      } else if (item.kind === "List") {
        const elems = nonTriviaChildren(item);
        if (elems.length > 0) {
          if (elems[0].kind === "Quote" && elems[0].children.length > 0) {
            paramAtom = atomInfo(elems[0].children[0]);
            itemMode = "quoted";
          } else {
            paramAtom = atomInfo(elems[0]);
          }
          if (elems.length > 1) {
            defaultExpr = elems[1];
          }
        }
      } else if (item.kind === "Quote" && item.children.length > 0) {
        paramAtom = atomInfo(item.children[0]);
        itemMode = "quoted";
      }

      if (defaultExpr) {
        stack.push({ node: defaultExpr, ctx: "evaluated", regionId });
      }

      if (!paramAtom) {
        if (!item.incomplete && !item.missingClose) {
          pushDiag({
            code: "MDL-SEM-001",
            message: "Malformed parameter specification in argument list.",
            start: item.start,
            end: item.end,
            severity: "warning",
            certainty: "likely",
          });
        }
        continue;
      }

      const paramKey = atomIdentityKey(paramAtom);
      if (seen.has(paramKey)) {
        pushDiag({
          code: "MDL-SEM-002",
          message: `Duplicate parameter '${paramAtom.text}' in argument list.`,
          start: paramAtom.start,
          end: paramAtom.end,
          severity: "warning",
          certainty: "proven",
        });
      } else {
        seen.add(paramKey);
        params.push(paramAtom.pname);
      }
      const detail: ParamDetail = {
        name: paramAtom.pname,
        rawSpelling: paramAtom.text,
        pname: paramAtom.pname,
        trailers: paramAtom.trailers,
        kind: itemMode,
        start: paramAtom.start,
        end: paramAtom.end,
      };
      paramDetails.push(detail);
      recordOccurrence(paramAtom, "param", "param-spec", regionId);
      symbols.push({
        name: paramAtom.pname,
        rawSpelling: paramAtom.text,
        pname: paramAtom.pname,
        trailers: paramAtom.trailers,
        kind: "local",
        start: paramAtom.start,
        end: paramAtom.end,
        regionId,
        certainty: "likely",
      });
    }
    return { params, paramDetails };
  };

  while (stack.length > 0) {
    const { node, ctx, regionId, inConditional } = stack.pop()!;

    // Compatibility checks for reader divergences (mdl-racket profile)
    if (config.profile === "mdl-racket") {
      if (node.kind === "Character" && node.token?.text.startsWith('!"')) {
        pushDiag({
          code: "MDL-CMP-002",
          message: "Legacy !\" character literal is not supported by mdl/parser.rkt (D-01).",
          start: node.start,
          end: node.end,
          severity: "warning",
          certainty: "proven",
        });
      } else if (
        node.kind === "LVal" &&
        node.children.some(
          (c) => c.kind === "LVal" || (c.kind === "Number" && c.token?.text.startsWith("."))
        )
      ) {
        pushDiag({
          code: "MDL-CMP-002",
          message: "Nested '..' LVAL raises a reader error in mdl/parser.rkt (D-03, issue #134).",
          start: node.start,
          end: node.end,
          severity: "warning",
          certainty: "proven",
        });
      }
    }

    if (node.kind === "Comment") {
      continue;
    }

    if (node.kind === "ReadMacro") {
      pushDiag({
        code: "MDL-DYN-001",
        message: "Read-time evaluation (% / %%) is not evaluated during static analysis.",
        start: node.start,
        end: node.end,
        severity: "info",
        certainty: "proven",
      });
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], ctx: "read-time", regionId, inConditional });
      }
      continue;
    }

    if (node.kind === "Quote") {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], ctx: "quoted-data", regionId, inConditional });
      }
      continue;
    }

    if (node.kind === "Typed") {
      const isDecl = node.prefix?.kind === "hashType" && node.prefix.typeName === "#DECL";
      if (node.prefix?.kind === "hashType") {
        // Record type reference on #TYPE prefix (excluding #)
        occurrences.push({
          pname: node.prefix.typeName.slice(1),
          rawSpelling: node.prefix.typeName,
          trailers: [],
          identityKey: node.prefix.typeName.slice(1),
          role: "type-ref",
          evalContext: isDecl ? "decl-syntax" : ctx,
          regionId,
          start: node.prefix.start,
          end: node.prefix.end,
        });
      }
      const nextCtx: EvalContext = isDecl ? "decl-syntax" : "quoted-data";
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], ctx: nextCtx, regionId, inConditional });
      }
      continue;
    }

    if (node.kind === "LVal" || node.kind === "GVal") {
      const inner = nonTriviaChildren(node)[0];
      const innerAtom = inner ? atomInfo(inner) : undefined;
      if (innerAtom) {
        recordOccurrence(
          innerAtom,
          node.kind === "LVal" ? "local-ref" : "global-ref",
          ctx,
          regionId
        );
      }
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], ctx, regionId, inConditional });
      }
      continue;
    }

    if (node.kind === "Atom") {
      const a = atomInfo(node);
      if (a && ctx === "quoted-data") {
        recordOccurrence(a, "quoted-atom", ctx, regionId);
      } else if (a && ctx === "decl-syntax") {
        recordOccurrence(a, "type-ref", ctx, regionId);
      }
      continue;
    }

    if (node.kind === "Form" && isEvaluatedContext(ctx) && !node.missingClose && !node.incomplete) {
      const elems = nonTriviaChildren(node);
      if (elems.length > 0) {
        const head = elems[0];
        const headAtom = atomInfo(head);
        const args = elems.slice(1);
        const hasSegmentArg = args.some((a) => a.kind === "Segment");

        if (
          head.kind === "String" ||
          (head.kind === "Number" && head.token?.kind === "number" && head.token.subkind === "float")
        ) {
          if (!hasTypeCustomization) {
            deferredLitHeadChecks.push({
              code: "MDL-SEM-005",
              message: `Literal ${head.kind} is not an APPLICABLE object in FORM head (unless APPLYTYPE/EVALTYPE customized).`,
              start: head.start,
              end: head.end,
              severity: "warning",
              certainty: "likely",
            });
          }
        } else if (headAtom) {
          recordOccurrence(headAtom, "invocation", ctx, regionId);
        }
        if (headAtom && isRootOrUnqualified(headAtom)) {
          const headName = headAtom.pname;

          if (TYPE_CUSTOMIZATION_ATOMS.has(headName)) {
            hasTypeCustomization = true;
          }

          // Detect reader customization (case-sensitive!)
          if (
            (headName === "SET" || headName === "SETG" || headName === "BIND") &&
            args.length >= 1
          ) {
            const targetAtom = atomInfo(args[0]);
            if (targetAtom && READER_CUSTOMIZATION_ATOMS.has(targetAtom.pname)) {
              readerUncertain = true;
              pushDiag({
                code: "MDL-DYN-002",
                message: `Dynamic ${targetAtom.pname} customization makes subsequent reader behavior uncertain.`,
                start: node.start,
                end: node.end,
                severity: "warning",
                certainty: "likely",
              });
            }
          } else if (
            headName === "PUT" &&
            args.length >= 1 &&
            (args[0].kind === "LVal" || args[0].kind === "GVal")
          ) {
            const inner = nonTriviaChildren(args[0])[0];
            const innerAtom = inner ? atomInfo(inner) : undefined;
            if (innerAtom && READER_CUSTOMIZATION_ATOMS.has(innerAtom.pname)) {
              readerUncertain = true;
              pushDiag({
                code: "MDL-DYN-002",
                message: `Dynamic PUT on ${args[0].kind === "GVal" ? "," : "."}${innerAtom.pname} makes subsequent reader behavior uncertain.`,
                start: node.start,
                end: node.end,
                severity: "warning",
                certainty: "likely",
              });
            }
          } else if (headName === "LINK") {
            pushDiag({
              code: "MDL-DYN-002",
              message: "LINK reader substitution introduces dynamic atom aliasing.",
              start: node.start,
              end: node.end,
              severity: "info",
              certainty: "proven",
            });
          }

          // Record FLOAD calls statically
          if (headName === "FLOAD") {
            const firstArg = args[0];
            let literalPath: string | undefined;
            let isDynamic = false;
            if (firstArg?.kind === "String" && firstArg.token?.kind === "string" && !firstArg.token.unterminated) {
              const raw = firstArg.token.text;
              literalPath = raw.slice(1, -1).replace(/\\(.)/g, "$1");
            } else {
              isDynamic = true;
            }
            floadCalls.push({
              start: node.start,
              end: node.end,
              literalPath,
              isConditional: Boolean(inConditional),
              isDynamic,
            });
          }

          // Registry lookup for arity & mdl-racket compatibility (strictly case-sensitive)
          const subr = getSubroutine(headName, safeRegistry);
          if (subr && isRootOrUnqualified(headAtom)) {
            if (
              !redefinedNames.has(headName) &&
              !readerUncertain &&
              subr.arityVerification === "verified" &&
              !hasSegmentArg &&
              (args.length < subr.minArgs || (subr.maxArgs !== null && args.length > subr.maxArgs))
            ) {
              deferredArityChecks.push({
                headName,
                diag: {
                  code: "MDL-SEM-004",
                  message: `${subr.name} expects ${subr.minArgs}${subr.maxArgs === null ? "+" : subr.maxArgs === subr.minArgs ? "" : `..${subr.maxArgs}`} arguments, got ${args.length} (assuming standard ${subr.name} binding).`,
                  start: head.start,
                  end: head.end,
                  severity: "warning",
                  certainty: "likely",
                },
              });
            }
            if (
              config.profile === "mdl-racket" &&
              (subr.runtime.status === "unsupported" || subr.runtime.status === "divergent")
            ) {
              pushDiag({
                code: "MDL-CMP-001",
                message: `${subr.name} is marked '${subr.runtime.status}' in MDL-Racket coverage.`,
                start: head.start,
                end: head.end,
                severity: "warning",
                certainty: "likely",
              });
            }
          }

          // Explicit semantic evaluation contexts and symbol/binding discovery
          if ((headName === "DEFINE" || headName === "DEFMAC") && args.length >= 2) {
            const nameAtom = atomInfo(args[0]);
            if (nameAtom) {
              if (isRootOrUnqualified(nameAtom)) {
                redefinedNames.add(nameAtom.pname);
              }
              let paramIdx = 1;
              let activationName: string | undefined;
              const newRegionId = bindingRegions.length + 1;
              if (args[1].kind === "Atom" && args.length >= 3 && args[2].kind === "List") {
                const actAtom = atomInfo(args[1]);
                if (actAtom) {
                  activationName = actAtom.pname;
                  recordOccurrence(actAtom, "param", "param-spec", newRegionId);
                  symbols.push({
                    name: actAtom.pname,
                    rawSpelling: actAtom.text,
                    pname: actAtom.pname,
                    trailers: actAtom.trailers,
                    kind: "local",
                    start: actAtom.start,
                    end: actAtom.end,
                    regionId: newRegionId,
                    certainty: "likely",
                  });
                }
                paramIdx = 2;
              }
              const { params, paramDetails } = inspectParamList(args[paramIdx], newRegionId);
              bindingRegions.push({
                id: newRegionId,
                kind: headName,
                start: node.start,
                end: node.end,
                parentId: regionId,
                activationName,
                params: paramDetails,
              });
              recordOccurrence(nameAtom, "definition", "param-spec", newRegionId);
              symbols.push({
                name: nameAtom.pname,
                rawSpelling: nameAtom.text,
                pname: nameAtom.pname,
                trailers: nameAtom.trailers,
                kind: headName === "DEFMAC" ? "macro" : "function",
                start: nameAtom.start,
                end: nameAtom.end,
                params,
                paramDetails,
                regionId: newRegionId,
                certainty: "likely",
              });

              const bodyArgs = args.slice(paramIdx + 1);
              const hasDecl = bodyArgs.some(
                (a) =>
                  a.kind === "Typed" &&
                  a.prefix?.kind === "hashType" &&
                  a.prefix.typeName === "#DECL"
              );
              if (!hasDecl && headName === "DEFINE") {
                pushDiag({
                  code: "MDL-STY-001",
                  message: `Function '${nameAtom.pname}' has no #DECL declaration.`,
                  start: nameAtom.start,
                  end: nameAtom.end,
                  severity: "info",
                  certainty: "proven",
                });
              }
              const bodyCtx: EvalContext = headName === "DEFMAC" ? "macro-body" : "function-body";
              for (let i = bodyArgs.length - 1; i >= 0; i--) {
                stack.push({
                  node: bodyArgs[i],
                  ctx: bodyCtx,
                  regionId: newRegionId,
                  inConditional: false,
                });
              }
              continue;
            }
          } else if (
            (headName === "FUNCTION" ||
              headName === "PROG" ||
              headName === "REPEAT" ||
              headName === "BIND") &&
            args.length >= 1
          ) {
            let paramIdx = 0;
            let activationName: string | undefined;
            const newRegionId = bindingRegions.length + 1;
            if (args[0].kind === "Atom" && args.length >= 2 && args[1].kind === "List") {
              const actAtom = atomInfo(args[0]);
              if (actAtom) {
                activationName = actAtom.pname;
                recordOccurrence(actAtom, "param", "param-spec", newRegionId);
                symbols.push({
                  name: actAtom.pname,
                  rawSpelling: actAtom.text,
                  pname: actAtom.pname,
                  trailers: actAtom.trailers,
                  kind: "local",
                  start: actAtom.start,
                  end: actAtom.end,
                  regionId: newRegionId,
                  certainty: "likely",
                });
              }
              paramIdx = 1;
            }
            const { paramDetails } = inspectParamList(args[paramIdx], newRegionId);
            bindingRegions.push({
              id: newRegionId,
              kind: headName,
              start: node.start,
              end: node.end,
              parentId: regionId,
              activationName,
              params: paramDetails,
            });
            const bodyArgs = args.slice(paramIdx + 1);
            const bodyCtx: EvalContext = headName === "FUNCTION" ? "function-body" : "evaluated";
            for (let i = bodyArgs.length - 1; i >= 0; i--) {
              stack.push({
                node: bodyArgs[i],
                ctx: bodyCtx,
                regionId: newRegionId,
                inConditional: false,
              });
            }
            continue;
          } else if (headName === "SETG" && args.length >= 1) {
            const nameAtom = atomInfo(args[0]);
            if (nameAtom) {
              if (isRootOrUnqualified(nameAtom)) {
                redefinedNames.add(nameAtom.pname);
              }
              recordOccurrence(nameAtom, "assignment-global", "evaluated", regionId);
              symbols.push({
                name: nameAtom.pname,
                rawSpelling: nameAtom.text,
                pname: nameAtom.pname,
                trailers: nameAtom.trailers,
                kind: "global",
                start: nameAtom.start,
                end: nameAtom.end,
                regionId,
                certainty: "likely",
              });
            }
            for (let i = args.length - 1; i >= 1; i--) {
              stack.push({ node: args[i], ctx: "evaluated", regionId, inConditional });
            }
            continue;
          } else if (headName === "SET" && args.length >= 1) {
            const nameAtom = atomInfo(args[0]);
            if (nameAtom) {
              recordOccurrence(nameAtom, "assignment-local", "evaluated", regionId);
              symbols.push({
                name: nameAtom.pname,
                rawSpelling: nameAtom.text,
                pname: nameAtom.pname,
                trailers: nameAtom.trailers,
                kind: "local",
                start: nameAtom.start,
                end: nameAtom.end,
                regionId,
                certainty: "likely",
              });
            }
            for (let i = args.length - 1; i >= 1; i--) {
              stack.push({ node: args[i], ctx: "evaluated", regionId, inConditional });
            }
            continue;
          } else if (headName === "NEWTYPE" && args.length >= 1) {
            const nameAtom = atomInfo(args[0]);
            if (nameAtom) {
              recordOccurrence(nameAtom, "definition", "evaluated", regionId);
              symbols.push({
                name: nameAtom.pname,
                rawSpelling: nameAtom.text,
                pname: nameAtom.pname,
                trailers: nameAtom.trailers,
                kind: "type",
                start: nameAtom.start,
                end: nameAtom.end,
                regionId,
                certainty: "likely",
              });
            }
            for (let i = args.length - 1; i >= 1; i--) {
              stack.push({ node: args[i], ctx: "evaluated", regionId, inConditional });
            }
            continue;
          } else if (headName === "QUOTE") {
            for (let i = args.length - 1; i >= 0; i--) {
              stack.push({ node: args[i], ctx: "quoted-data", regionId, inConditional });
            }
            continue;
          } else if (headName === "GDECL") {
            // <GDECL (ATOM1 ATOM2 ...) TYPE ...>
            for (let i = 0; i < args.length; i += 2) {
              const varsNode = args[i];
              const typeNode = args[i + 1];
              if (varsNode?.kind === "List") {
                for (const item of nonTriviaChildren(varsNode)) {
                  const vAtom = atomInfo(item);
                  if (vAtom) {
                    recordOccurrence(vAtom, "declaration", "decl-syntax", regionId);
                    symbols.push({
                      name: vAtom.pname,
                      rawSpelling: vAtom.text,
                      pname: vAtom.pname,
                      trailers: vAtom.trailers,
                      kind: "global",
                      start: vAtom.start,
                      end: vAtom.end,
                      regionId,
                      isManifest: false,
                      certainty: "likely",
                    });
                  } else {
                    stack.push({ node: item, ctx: "decl-syntax", regionId, inConditional });
                  }
                }
              } else if (varsNode) {
                stack.push({ node: varsNode, ctx: "decl-syntax", regionId, inConditional });
              }
              if (typeNode) {
                stack.push({ node: typeNode, ctx: "decl-syntax", regionId, inConditional });
              }
            }
            continue;
          } else if (headName === "MANIFEST") {
            // <MANIFEST ATOM1 ATOM2 ...> declares constant global atoms
            for (let i = args.length - 1; i >= 0; i--) {
              const mAtom = atomInfo(args[i]);
              if (mAtom) {
                recordOccurrence(mAtom, "declaration", "decl-syntax", regionId);
                symbols.push({
                  name: mAtom.pname,
                  rawSpelling: mAtom.text,
                  pname: mAtom.pname,
                  trailers: mAtom.trailers,
                  kind: "global",
                  start: mAtom.start,
                  end: mAtom.end,
                  regionId,
                  isManifest: true,
                  certainty: "likely",
                });
              } else {
                stack.push({ node: args[i], ctx: "decl-syntax", regionId, inConditional });
              }
            }
            continue;
          } else if (headName === "COND") {
            // Each clause is a LIST (predicate body...); clause elements are evaluated,
            // with body expressions marked inConditional = true.
            for (let i = args.length - 1; i >= 0; i--) {
              const clause = args[i];
              if (clause.kind === "List") {
                const clauseElems = nonTriviaChildren(clause);
                for (let j = clauseElems.length - 1; j >= 0; j--) {
                  stack.push({
                    node: clauseElems[j],
                    ctx: "evaluated",
                    regionId,
                    inConditional: i > 0 || j > 0 || Boolean(inConditional),
                  });
                }
              } else {
                stack.push({ node: clause, ctx: "fsubr-arg", regionId, inConditional: true });
              }
            }
            continue;
          } else if (CONDITIONAL_FORMS.has(headName)) {
            for (let i = args.length - 1; i >= 0; i--) {
              stack.push({
                node: args[i],
                ctx: "evaluated",
                regionId,
                inConditional: i > 0 || Boolean(inConditional),
              });
            }
            continue;
          }
        }
      }
    }

    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push({ node: node.children[i], ctx, regionId, inConditional });
    }
  }

  // Emit deferred order-independent checks
  for (const item of deferredArityChecks) {
    if (!redefinedNames.has(item.headName)) {
      pushDiag(item.diag);
    }
  }
  if (!hasTypeCustomization) {
    for (const d of deferredLitHeadChecks) {
      pushDiag(d);
    }
  }

  // Apply rule severity overrides from config
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const d of rawDiagnostics) {
    const override = resolveOverride(d.code, config);
    if (override === "off") continue;
    diagnostics.push(override ? { ...d, severity: override } : d);
  }

  occurrences.sort((a, b) => a.start - b.start || a.end - b.end);

  return {
    doc,
    lineIndex,
    config,
    symbols,
    diagnostics,
    hasReadTimeEvaluation: doc.hasReadTimeEvaluation,
    readerUncertain,
    documentIndex: {
      occurrences,
      bindingRegions,
      floadCalls,
      redefinedNames: [...redefinedNames],
      hasTypeCustomization,
    },
  };
}
