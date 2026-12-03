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
  // raw includes surrounding quotes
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
  if (node.kind === "String" || node.kind === "Number") return true;
  if (node.kind === "Atom" && node.token) {
    const c = node.token.text[0];
    return c === "*" || c === "-" || c === "+" || (c >= "0" && c <= "9");
  }
  return false;
}

/**
 * Projects a CST DocumentNode to mdl/parser.rkt's JSON AST shape.
 * Emulates documented parser.rkt quirks (D-01..D-06) and records their IDs.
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

  const convert = (node: CstNode): RacketAstNode | null => {
    const lc = lineCol1Based(starts, node.start);
    switch (node.kind) {
      case "LangLine":
        recordDivergence("D-06", lc.line, lc.column);
        return null;
      case "Comment":
        return null;
      case "String": {
        const tok = node.token as StringToken;
        return { kind: "string", value: unescapeString(tok.text), ...lc };
      }
      case "Character": {
        const raw = node.token?.text ?? "";
        if (raw.startsWith('!"')) {
          recordDivergence("D-01", lc.line, lc.column);
        }
        return { kind: "character", value: { char: raw.slice(2) }, ...lc };
      }
      case "Number":
        return { kind: "atom", value: node.token?.text ?? "", ...lc };
      case "Atom": {
        const tok = node.token!;
        if (tok.kind === "atom") {
          return {
            kind: tok.escaped ? "escaped-atom" : "atom",
            value: unescapeAtomText(tok.text),
            ...lc,
          };
        }
        return { kind: "atom", value: tok.text, ...lc };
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
        for (const ch of node.children) {
          pushConverted(ch, items);
        }
        return { kind: kindMap[node.kind], value: items, ...lc };
      }
      case "Quote": {
        const p = payloadOf(node);
        return { kind: "quote", value: p ? convert(p) : null, ...lc };
      }
      case "LVal": {
        const p = payloadOf(node);
        if (p && p.kind === "LVal") {
          recordDivergence("D-03", lc.line, lc.column);
        }
        if (p && p.kind === "Atom" && p.token?.kind === "atom") {
          return { kind: "local", value: p.token.text.replace(/\\(.)/g, "$1"), ...lc };
        }
        return { kind: "local", value: p ? convert(p)?.value : "", ...lc };
      }
      case "GVal": {
        const p = payloadOf(node);
        if (p && p.kind === "Atom" && p.token?.kind === "atom") {
          return { kind: "global", value: unescapeAtomText(p.token.text), ...lc };
        }
        return { kind: "global", value: p ? convert(p) : null, ...lc };
      }
      case "Segment": {
        const p = payloadOf(node);
        return { kind: "splice", value: p ? convert(p) : null, ...lc };
      }
      case "ReadMacro": {
        const p = payloadOf(node);
        const inner = p ? convert(p) : null;
        if (node.prefix?.kind === "prefix" && node.prefix.prefix === "%%") {
          recordDivergence("D-05", lc.line, lc.column);
          return {
            kind: "percent",
            value: { kind: "percent", value: inner, line: lc.line, column: lc.column + 1 },
            ...lc,
          };
        }
        return { kind: "percent", value: inner, ...lc };
      }
      case "Typed": {
        const hashTok = node.prefix;
        const name = hashTok?.kind === "hashType" ? hashTok.typeName : "#";
        let p = payloadOf(node);
        // D-02 & #DECL #DECL collapsing (parser.rkt:209-232)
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
            const listAst = convert(p);
            return { kind: "decl", value: listAst?.value ?? [], ...lc };
          }
        }
        if (name.toUpperCase() === "#FALSE" && p && p.kind === "List") {
          const listAst = convert(p);
          return { kind: "false", value: listAst?.value ?? [], ...lc };
        }
        if (p && (p.kind === "Template" || (/^#[A-Za-z]/.test(name) && startsTypedPayloadChar(p)))) {
          return { kind: "typed", value: { type: name, payload: convert(p) }, ...lc };
        }
        // Fallback: parser.rkt emits atom for #NAME when not followed by { or literal
        recordDivergence("D-02", lc.line, lc.column);
        return { kind: "atom", value: name, ...lc };
      }
      default:
        return null;
    }
  };

  const pushConverted = (ch: CstNode, out: RacketAstNode[]): void => {
    if (ch.kind === "Typed" && ch.prefix?.kind === "hashType") {
      const p = payloadOf(ch);
      const name = ch.prefix.typeName;
      const isSpecial =
        name.toUpperCase() === "#DECL" ||
        name.toUpperCase() === "#FALSE" ||
        (p && (p.kind === "Template" || (/^#[A-Za-z]/.test(name) && startsTypedPayloadChar(p))));
      const c = convert(ch);
      if (c) out.push(c);
      if (!isSpecial && p) {
        pushConverted(p, out);
      }
    } else {
      const c = convert(ch);
      if (c) out.push(c);
    }
  };

  const nodes: RacketAstNode[] = [];
  for (const ch of doc.children) {
    pushConverted(ch, nodes);
  }

  return { ok: true, nodes, divergences: [...divergences], divergenceSites };
}
