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

export interface SymbolDef {
  name: string;
  rawSpelling: string;
  pname: string;
  trailers: string[];
  kind: "function" | "macro" | "global" | "local" | "type";
  start: number;
  end: number;
  params?: string[];
  certainty: DiagnosticCertainty;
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
}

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
  if (code in config.rules) return config.rules[code];
  if (code in config.styleRules) return config.styleRules[code];
  return undefined;
}

function isRootOrUnqualified(atom: AtomToken): boolean {
  return (
    atom.trailers.length === 0 ||
    (atom.trailers.length === 1 && atom.trailers[0] === "")
  );
}

function atomIdentityKey(atom: AtomToken): string {
  return atom.trailers.length === 0
    ? atom.pname
    : `${atom.pname}!-${atom.trailers.join("!-")}`;
}

export function analyzeDocument(
  text: string,
  config: AnalysisConfig = DEFAULT_ANALYSIS_CONFIG,
  registry: MdlRegistry = loadRegistry()
): AnalysisResult {
  const doc = parse(text, config.maxFileSize ? { maxFileSize: config.maxFileSize } : {});
  const lineIndex = new LineIndex(text);
  const symbols: SymbolDef[] = [];
  const rawDiagnostics: AnalysisDiagnostic[] = [...doc.diagnostics];

  if (doc.tooLarge) {
    return {
      doc,
      lineIndex,
      config,
      symbols,
      diagnostics: rawDiagnostics,
      hasReadTimeEvaluation: false,
      readerUncertain: false,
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

  interface WalkFrame {
    node: CstNode;
    quoted: boolean;
  }

  const stack: WalkFrame[] = [];
  for (let i = doc.children.length - 1; i >= 0; i--) {
    stack.push({ node: doc.children[i], quoted: false });
  }

  const inspectParamList = (listNode: CstNode): string[] => {
    const params: string[] = [];
    if (listNode.kind !== "List") {
      pushDiag({
        code: "MDL-SEM-001",
        message: "Expected parameter LIST in function/binding form.",
        start: listNode.start,
        end: listNode.end,
        severity: "error",
        certainty: "proven",
      });
      return params;
    }
    const seen = new Set<string>();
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
        }
        continue;
      }
      let paramAtom: AtomToken | undefined;
      if (item.kind === "Atom") {
        paramAtom = atomInfo(item);
      } else if (item.kind === "List") {
        const elems = nonTriviaChildren(item);
        if (elems.length > 0) {
          if (elems[0].kind === "Quote" && elems[0].children.length > 0) {
            paramAtom = atomInfo(elems[0].children[0]);
          } else {
            paramAtom = atomInfo(elems[0]);
          }
        }
      } else if (item.kind === "Quote" && item.children.length > 0) {
        paramAtom = atomInfo(item.children[0]);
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
          start: item.start,
          end: item.end,
          severity: "warning",
          certainty: "proven",
        });
      } else {
        seen.add(paramKey);
        params.push(paramAtom.pname);
      }
      symbols.push({
        name: paramAtom.pname,
        rawSpelling: paramAtom.text,
        pname: paramAtom.pname,
        trailers: paramAtom.trailers,
        kind: "local",
        start: item.start,
        end: item.end,
        certainty: "likely",
      });
    }
    return params;
  };

  while (stack.length > 0) {
    const { node, quoted } = stack.pop()!;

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

    if (node.kind === "ReadMacro") {
      pushDiag({
        code: "MDL-DYN-001",
        message: "Read-time evaluation (% / %%) is not evaluated during static analysis.",
        start: node.start,
        end: node.end,
        severity: "info",
        certainty: "proven",
      });
    }

    if (node.kind === "Quote" || node.kind === "Typed") {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], quoted: true });
      }
      continue;
    }

    if (node.kind === "Comment") {
      continue;
    }

    if (node.kind === "Form" && !quoted && !node.missingClose && !node.incomplete) {
      const elems = nonTriviaChildren(node);
      if (elems.length > 0) {
        const head = elems[0];
        const headAtom = atomInfo(head);
        const args = elems.slice(1);
        const hasSegmentArg = args.some((a) => a.kind === "Segment");

        if (head.kind === "String" || (head.kind === "Number" && head.token?.kind === "number" && head.token.subkind === "float")) {
          pushDiag({
            code: "MDL-SEM-005",
            message: `Literal ${head.kind} is not an APPLICABLE object in FORM head.`,
            start: head.start,
            end: head.end,
            severity: "error",
            certainty: "proven",
          });
        } else if (headAtom && isRootOrUnqualified(headAtom)) {
          const upper = headAtom.pname.toUpperCase();

          // Detect reader customization
          if (
            (upper === "SET" || upper === "SETG" || upper === "BIND") &&
            args.length >= 1
          ) {
            const targetAtom = atomInfo(args[0]);
            if (targetAtom && READER_CUSTOMIZATION_ATOMS.has(targetAtom.pname.toUpperCase())) {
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
            upper === "PUT" &&
            args.length >= 1 &&
            (args[0].kind === "LVal" || args[0].kind === "GVal")
          ) {
            const inner = nonTriviaChildren(args[0])[0];
            const innerAtom = inner ? atomInfo(inner) : undefined;
            if (innerAtom && READER_CUSTOMIZATION_ATOMS.has(innerAtom.pname.toUpperCase())) {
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
          } else if (upper === "LINK") {
            pushDiag({
              code: "MDL-DYN-002",
              message: "LINK reader substitution introduces dynamic atom aliasing.",
              start: node.start,
              end: node.end,
              severity: "info",
              certainty: "proven",
            });
          }

          // Symbol & binding discovery
          if ((upper === "DEFINE" || upper === "DEFMAC") && args.length >= 2) {
            const nameAtom = atomInfo(args[0]);
            if (nameAtom) {
              // Optional activation ATOM before parameter LIST: <DEFINE FOO ACT (ARGS) ...>
              let paramIdx = 1;
              if (args[1].kind === "Atom" && args.length >= 3 && args[2].kind === "List") {
                const actAtom = atomInfo(args[1]);
                if (actAtom) {
                  symbols.push({
                    name: actAtom.pname,
                    rawSpelling: actAtom.text,
                    pname: actAtom.pname,
                    trailers: actAtom.trailers,
                    kind: "local",
                    start: actAtom.start,
                    end: actAtom.end,
                    certainty: "likely",
                  });
                }
                paramIdx = 2;
              }
              const params = inspectParamList(args[paramIdx]);
              symbols.push({
                name: nameAtom.pname,
                rawSpelling: nameAtom.text,
                pname: nameAtom.pname,
                trailers: nameAtom.trailers,
                kind: upper === "DEFMAC" ? "macro" : "function",
                start: nameAtom.start,
                end: nameAtom.end,
                params,
                certainty: "likely",
              });
              const hasDecl = args.slice(paramIdx + 1).some(
                (a) =>
                  a.kind === "Typed" &&
                  a.prefix?.kind === "hashType" &&
                  a.prefix.typeName.toUpperCase() === "#DECL"
              );
              if (!hasDecl && upper === "DEFINE") {
                pushDiag({
                  code: "MDL-STY-001",
                  message: `Function '${nameAtom.pname}' has no #DECL declaration.`,
                  start: nameAtom.start,
                  end: nameAtom.end,
                  severity: "info",
                  certainty: "proven",
                });
              }
            }
          } else if (
            (upper === "FUNCTION" || upper === "PROG" || upper === "REPEAT" || upper === "BIND") &&
            args.length >= 1
          ) {
            let paramIdx = 0;
            if (args[0].kind === "Atom" && args.length >= 2 && args[1].kind === "List") {
              const actAtom = atomInfo(args[0]);
              if (actAtom) {
                symbols.push({
                  name: actAtom.pname,
                  rawSpelling: actAtom.text,
                  pname: actAtom.pname,
                  trailers: actAtom.trailers,
                  kind: "local",
                  start: actAtom.start,
                  end: actAtom.end,
                  certainty: "likely",
                });
              }
              paramIdx = 1;
            }
            inspectParamList(args[paramIdx]);
          } else if (upper === "SETG" && args.length >= 1) {
            const nameAtom = atomInfo(args[0]);
            if (nameAtom) {
              symbols.push({
                name: nameAtom.pname,
                rawSpelling: nameAtom.text,
                pname: nameAtom.pname,
                trailers: nameAtom.trailers,
                kind: "global",
                start: nameAtom.start,
                end: nameAtom.end,
                certainty: "likely",
              });
            }
          } else if (upper === "SET" && args.length >= 1) {
            const nameAtom = atomInfo(args[0]);
            if (nameAtom) {
              symbols.push({
                name: nameAtom.pname,
                rawSpelling: nameAtom.text,
                pname: nameAtom.pname,
                trailers: nameAtom.trailers,
                kind: "local",
                start: nameAtom.start,
                end: nameAtom.end,
                certainty: "likely",
              });
            }
          } else if (upper === "NEWTYPE" && args.length >= 1) {
            const nameAtom = atomInfo(args[0]);
            if (nameAtom) {
              symbols.push({
                name: nameAtom.pname,
                rawSpelling: nameAtom.text,
                pname: nameAtom.pname,
                trailers: nameAtom.trailers,
                kind: "type",
                start: nameAtom.start,
                end: nameAtom.end,
                certainty: "likely",
              });
            }
          }

          // Registry lookup for arity & mdl-racket compatibility
          const subr = getSubroutine(headAtom.pname, registry);
          if (subr && headAtom.trailers.length === 0) {
            if (!hasSegmentArg && (args.length < subr.minArgs || (subr.maxArgs !== null && args.length > subr.maxArgs))) {
              pushDiag({
                code: "MDL-SEM-004",
                message: `${subr.name} expects ${subr.minArgs}${subr.maxArgs === null ? "+" : subr.maxArgs === subr.minArgs ? "" : `..${subr.maxArgs}`} arguments, got ${args.length}.`,
                start: head.start,
                end: head.end,
                severity: "error",
                certainty: "proven",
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

          if (upper === "QUOTE" || upper === "GDECL" || upper === "MANIFEST") {
            // Visit children as quoted so MDL-DYN-001 / MDL-CMP-002 still fire without evaluating type specs
            for (let i = node.children.length - 1; i >= 0; i--) {
              stack.push({ node: node.children[i], quoted: true });
            }
            continue;
          }
        }
      }
    }

    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push({ node: node.children[i], quoted });
    }
  }

  // Apply rule severity overrides from config
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const d of rawDiagnostics) {
    const override = resolveOverride(d.code, config);
    if (override === "off") continue;
    diagnostics.push(override ? { ...d, severity: override } : d);
  }

  return {
    doc,
    lineIndex,
    config,
    symbols,
    diagnostics,
    hasReadTimeEvaluation: doc.hasReadTimeEvaluation,
    readerUncertain,
  };
}
