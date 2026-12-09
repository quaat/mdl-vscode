import { CstNode, DocumentNode, StringToken } from "./types";

export interface RacketAstNode {
  kind: string;
  value: unknown;
  line: number;
  column: number;
}

export interface DivergenceSite {
  id: string;
  line: number;
  column: number;
}

export interface RacketProjectionResult {
  ok: boolean;
  nodes: RacketAstNode[];
  divergences: string[];
  divergenceSites: DivergenceSite[];
  error?: { message: string; line: number; column: number };
}

function unescapeString(raw: string): string {
  const inner = raw.slice(1, raw.endsWith('"') && raw.length >= 2 ? -1 : raw.length);
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "\\" && i + 1 < inner.length) {
      i += 1;
      out += inner[i];
    } else {
      out += inner[i];
    }
  }
  return out;
}

/**
 * Decode a quoted MDL string literal token using MDL backslash-escape rules.
 * Returns `undefined` if `raw` is not a complete double-quoted string literal.
 */
export function decodeMdlStringLiteral(raw: string): string | undefined {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) {
    return undefined;
  }
  let trailingBackslashes = 0;
  for (let i = raw.length - 2; i >= 1 && raw[i] === "\\"; i--) {
    trailingBackslashes += 1;
  }
  if (trailingBackslashes % 2 === 1) {
    return undefined;
  }
  return unescapeString(raw);
}

function unescapeAtomText(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\" && i + 1 < raw.length) {
      i += 1;
      out += raw[i];
    } else {
      out += raw[i];
    }
  }
  return out;
}

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function lineCol1Based(starts: number[], offset: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  const lineIdx = hi;
  return { line: lineIdx + 1, column: offset - starts[lineIdx] + 1 };
}

function payloadOf(node: CstNode): CstNode | undefined {
  for (const ch of node.children) {
    if (ch.kind !== "Comment" && ch.kind !== "LangLine") return ch;
  }
  return undefined;
}

function startsTypedPayloadChar(node: CstNode): boolean {
  if (node.kind === "String") return true;
  if (node.kind === "Number" && node.token) {
    const c = node.token.text[0];
    return c !== ".";
  }
  if (node.kind === "Atom" && node.token) {
    const c = node.token.text[0];
    return c === "*" || c === "-" || c === "+" || (c >= "0" && c <= "9");
  }
  return false;
}

class ProjectionAbort extends Error {
  constructor(
    message: string,
    public readonly line: number,
    public readonly column: number
  ) {
    super(message);
  }
}

interface WorkItem {
  node: CstNode;
  target: RacketAstNode[];
  onDone?: (produced: RacketAstNode | null) => void;
}

/**
 * Iteratively projects a CST DocumentNode to mdl/parser.rkt's JSON AST shape.
 * Emulates documented parser.rkt quirks (D-01..D-06) and records their sites.
 */
export function toRacketAst(doc: DocumentNode, sourceText?: string): RacketProjectionResult {
  const text = sourceText ?? doc.tokens.map((t) => t.text).join("");
  const starts = buildLineStarts(text);
  const divergences = new Set<string>();
  const divergenceSites: DivergenceSite[] = [];

  const recordDivergence = (id: string, line: number, column: number): void => {
    divergences.add(id);
    divergenceSites.push({ id, line, column });
  };

  if (doc.tooLarge) {
    return {
      ok: false,
      nodes: [],
      divergences: [],
      divergenceSites: [],
      error: { message: "file too large", line: 1, column: 1 },
    };
  }

  for (const d of doc.diagnostics) {
    if (d.code === "MDL-SYN-006" || d.code === "MDL-SYN-007") {
      const lc = lineCol1Based(starts, d.start);
      recordDivergence("D-04", lc.line, lc.column);
    } else if (d.severity === "error") {
      const lc = lineCol1Based(starts, d.start);
      return {
        ok: false,
        nodes: [],
        divergences: [...divergences],
        divergenceSites,
        error: { message: d.message, line: lc.line, column: lc.column },
      };
    }
  }

  const rootNodes: RacketAstNode[] = [];
  const work: WorkItem[] = [];

  const scheduleList = (children: CstNode[], target: RacketAstNode[]): void => {
    for (let i = children.length - 1; i >= 0; i--) {
      const ch = children[i];
      if (ch.kind === "Typed" && ch.prefix?.kind === "hashType") {
        const p = payloadOf(ch);
        const name = ch.prefix.typeName;
        const isSpecial =
          name.toUpperCase() === "#DECL" ||
          (name.toUpperCase() === "#FALSE" && p?.kind === "List") ||
          (p && (p.kind === "Template" || (/^#[A-Za-z]/.test(name) && startsTypedPayloadChar(p))));
        if (!isSpecial && p) {
          work.push({ node: p, target });
        }
      }
      work.push({ node: ch, target });
    }
  };

  scheduleList(doc.children, rootNodes);

  try {
    while (work.length > 0) {
      const item = work.pop()!;
      const node = item.node;
      const lc = lineCol1Based(starts, node.start);
      const emit = (produced: RacketAstNode | null): void => {
        if (item.onDone) {
          item.onDone(produced);
        } else if (produced) {
          item.target.push(produced);
        }
      };

      switch (node.kind) {
        case "LangLine":
          recordDivergence("D-06", lc.line, lc.column);
          emit(null);
          break;
        case "Comment":
          emit(null);
          break;
        case "String": {
          const tok = node.token as StringToken;
          emit({ kind: "string", value: unescapeString(tok.text), ...lc });
          break;
        }
        case "Character": {
          const raw = node.token?.text ?? "";
          if (raw.startsWith('!"')) {
            recordDivergence("D-01", lc.line, lc.column);
          }
          emit({ kind: "character", value: { char: raw.slice(2) }, ...lc });
          break;
        }
        case "Number":
          emit({ kind: "atom", value: node.token?.text ?? "", ...lc });
          break;
        case "Atom": {
          const tok = node.token!;
          if (tok.kind === "atom") {
            emit({
              kind: tok.escaped ? "escaped-atom" : "atom",
              value: unescapeAtomText(tok.text),
              ...lc,
            });
          } else {
            emit({ kind: "atom", value: tok.text, ...lc });
          }
          break;
        }
        case "Form":
        case "List":
        case "Vector":
        case "UVector":
        case "Template": {
          const kindMap: Record<string, string> = {
            Form: "form",
            List: "list",
            Vector: "vector",
            UVector: "uvector",
            Template: "brace",
          };
          const items: RacketAstNode[] = [];
          emit({ kind: kindMap[node.kind], value: items, ...lc });
          scheduleList(node.children, items);
          break;
        }
        case "Quote": {
          const p = payloadOf(node);
          const out: RacketAstNode = { kind: "quote", value: null, ...lc };
          emit(out);
          if (p) {
            work.push({
              node: p,
              target: [],
              onDone: (res) => {
                out.value = res;
              },
            });
          }
          break;
        }
        case "LVal": {
          const p = payloadOf(node);
          const hasTrivia =
            (node.triviaTokens && node.triviaTokens.length > 0) ||
            node.children.some((c) => c.kind === "Comment");
          if (hasTrivia || !p) {
            throw new ProjectionAbort("empty local reference", lc.line, lc.column);
          }
          if (p.kind === "LVal" || (p.kind === "Number" && p.token?.text.startsWith("."))) {
            recordDivergence("D-03", lc.line, lc.column);
            const out: RacketAstNode = { kind: "local", value: "", ...lc };
            emit(out);
            work.push({
              node: p,
              target: [],
              onDone: (res) => {
                out.value = res?.value ?? "";
              },
            });
          } else if (p.kind === "Atom" && p.token?.kind === "atom") {
            emit({ kind: "local", value: unescapeAtomText(p.token.text), ...lc });
          } else if (p.kind === "Number" && p.token) {
            emit({ kind: "local", value: p.token.text, ...lc });
          } else {
            throw new ProjectionAbort("empty local reference", lc.line, lc.column);
          }
          break;
        }
        case "GVal": {
          const p = payloadOf(node);
          const hasTrivia =
            (node.triviaTokens && node.triviaTokens.length > 0) ||
            node.children.some((c) => c.kind === "Comment");
          if (!hasTrivia && p && p.kind === "Atom" && p.token?.kind === "atom") {
            emit({ kind: "global", value: unescapeAtomText(p.token.text), ...lc });
          } else if (!hasTrivia && p && p.kind === "Number" && p.token) {
            emit({ kind: "global", value: p.token.text, ...lc });
          } else {
            const out: RacketAstNode = { kind: "global", value: null, ...lc };
            emit(out);
            if (p) {
              work.push({
                node: p,
                target: [],
                onDone: (res) => {
                  out.value = res;
                },
              });
            }
          }
          break;
        }
        case "Segment": {
          const p = payloadOf(node);
          const out: RacketAstNode = { kind: "splice", value: null, ...lc };
          emit(out);
          if (p) {
            work.push({
              node: p,
              target: [],
              onDone: (res) => {
                out.value = res;
              },
            });
          }
          break;
        }
        case "ReadMacro": {
          const p = payloadOf(node);
          const isDouble = node.prefix?.kind === "prefix" && node.prefix.prefix === "%%";
          if (isDouble) {
            recordDivergence("D-05", lc.line, lc.column);
            const innerNode: RacketAstNode = {
              kind: "percent",
              value: null,
              line: lc.line,
              column: lc.column + 1,
            };
            emit({ kind: "percent", value: innerNode, ...lc });
            if (p) {
              work.push({
                node: p,
                target: [],
                onDone: (res) => {
                  innerNode.value = res;
                },
              });
            }
          } else {
            const out: RacketAstNode = { kind: "percent", value: null, ...lc };
            emit(out);
            if (p) {
              work.push({
                node: p,
                target: [],
                onDone: (res) => {
                  out.value = res;
                },
              });
            }
          }
          break;
        }
        case "Typed": {
          const hashTok = node.prefix;
          const name = hashTok?.kind === "hashType" ? hashTok.typeName : "#";
          let p = payloadOf(node);
          if (name.toUpperCase() === "#DECL") {
            while (
              p &&
              p.kind === "Typed" &&
              p.prefix?.kind === "hashType" &&
              p.prefix.typeName.toUpperCase() === "#DECL"
            ) {
              p = payloadOf(p);
            }
            if (p && p.kind === "List") {
              const items: RacketAstNode[] = [];
              emit({ kind: "decl", value: items, ...lc });
              scheduleList(p.children, items);
            } else {
              throw new ProjectionAbort("#DECL requires a parenthesized payload", lc.line, lc.column);
            }
            break;
          }
          if (name.toUpperCase() === "#FALSE" && p && p.kind === "List") {
            const items: RacketAstNode[] = [];
            emit({ kind: "false", value: items, ...lc });
            scheduleList(p.children, items);
            break;
          }
          if (p && (p.kind === "Template" || (/^#[A-Za-z]/.test(name) && startsTypedPayloadChar(p)))) {
            const typedVal: { type: string; payload: RacketAstNode | null } = {
              type: name,
              payload: null,
            };
            emit({ kind: "typed", value: typedVal, ...lc });
            work.push({
              node: p,
              target: [],
              onDone: (res) => {
                typedVal.payload = res;
              },
            });
            break;
          }
          recordDivergence("D-02", lc.line, lc.column);
          emit({ kind: "atom", value: name, ...lc });
          break;
        }
        default:
          emit(null);
          break;
      }
    }
  } catch (err) {
    if (err instanceof ProjectionAbort) {
      return {
        ok: false,
        nodes: [],
        divergences: [...divergences],
        divergenceSites,
        error: { message: err.message, line: err.line, column: err.column },
      };
    }
    throw err;
  }

  return { ok: true, nodes: rootNodes, divergences: [...divergences], divergenceSites };
}
