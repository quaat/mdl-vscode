import { getSubroutine, getType, loadRegistry, MdlRegistry } from "@mdl-tools/registry";
import { CstNode, innermostOpenContainerAt, nodeAt, Token } from "@mdl-tools/syntax";
import { AnalysisResult } from "./analyze";

export interface HoverInfo {
  markdown: string;
  start: number;
  end: number;
}

export interface CompletionCandidate {
  label: string;
  kind: "function" | "keyword" | "variable" | "type" | "modifier";
  detail?: string;
  documentation?: string;
}

export interface SignatureHelpInfo {
  label: string;
  documentation?: string;
  parameters: Array<{ label: string }>;
  activeParameter: number;
}

function tokenAt(tokens: Token[], offset: number): Token | undefined {
  let lo = 0;
  let hi = tokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const tok = tokens[mid];
    if (offset < tok.start) {
      hi = mid - 1;
    } else if (offset >= tok.end) {
      lo = mid + 1;
    } else {
      return tok;
    }
  }
  return undefined;
}

function isInsideCommentOrString(analysis: AnalysisResult, offset: number): boolean {
  const tok = tokenAt(analysis.doc.tokens, offset);
  if (tok && tok.kind === "string") return true;
  let cur: CstNode = analysis.doc;
  while (true) {
    let found: CstNode | undefined;
    for (const ch of cur.children) {
      if (offset >= ch.start && offset < ch.end) {
        if (ch.kind === "Comment") return true;
        found = ch;
        break;
      }
    }
    if (!found) return false;
    cur = found;
  }
}

export function getHover(
  analysis: AnalysisResult,
  offset: number,
  registry: MdlRegistry = loadRegistry()
): HoverInfo | undefined {
  if (analysis.doc.tooLarge) return undefined;
  const tok = tokenAt(analysis.doc.tokens, offset);
  if (!tok || tok.kind === "whitespace" || tok.kind === "string") {
    return undefined;
  }

  let lookupName: string | undefined;
  let typeLookup: string | undefined;
  if (tok.kind === "atom") {
    lookupName = tok.pname;
  } else if (tok.kind === "hashType") {
    typeLookup = tok.typeName.slice(1);
  } else {
    return undefined;
  }

  const lines: string[] = [];
  if (lookupName) {
    const subr = getSubroutine(lookupName, registry);
    if (subr) {
      lines.push(`\`\`\`mdl\n${subr.rawSignature}\n${subr.rawDecl}\n\`\`\``);
      lines.push(subr.summary);
      lines.push(
        `**Classification**: \`${subr.kind}\` (${subr.evalBehavior}) · **MDL-Racket**: \`${subr.runtime.status}\``
      );
      lines.push(`[Manual §${subr.manualRef.section}](${registry.manualBaseUrl}${subr.manualRef.url})`);
    }
    const typeEntry = getType(lookupName, registry);
    if (typeEntry) {
      lines.push(typeEntry.summary);
      lines.push(
        `**TYPEPRIM**: \`${typeEntry.typeprim}\` · **Applicable**: \`${typeEntry.applicable}\` · **MDL-Racket**: \`${typeEntry.runtime.status}\``
      );
    }
    const syms = analysis.symbols.filter((s) => s.pname === lookupName);
    if (syms.length > 0) {
      const s = syms[0];
      lines.push(
        `**Workspace ${s.kind}**: \`${s.rawSpelling}\` (certainty: \`${s.certainty}\`)`
      );
    }
  } else if (typeLookup) {
    const typeEntry = getType(typeLookup, registry);
    if (typeEntry) {
      lines.push(typeEntry.summary);
      lines.push(`[Manual §${typeEntry.manualRef.section}](${registry.manualBaseUrl}${typeEntry.manualRef.url})`);
    }
  }

  if (lines.length === 0) return undefined;
  return {
    markdown: lines.join("\n\n"),
    start: tok.start,
    end: tok.end,
  };
}

const ARG_MODIFIERS = ['"AUX"', '"OPTIONAL"', '"OPT"', '"ARGS"', '"TUPLE"', '"NAME"', '"ACT"', '"BIND"', '"CALL"', '"QUOTE"', '"EXTRA"', '"VALUE"'];

export function getCompletions(
  analysis: AnalysisResult,
  offset: number,
  registry: MdlRegistry = loadRegistry()
): CompletionCandidate[] {
  if (analysis.doc.tooLarge) return [];
  if (isInsideCommentOrString(analysis, offset)) {
    return [];
  }

  const tok = tokenAt(analysis.doc.tokens, Math.max(0, offset - 1));
  const container = innermostOpenContainerAt(analysis.doc, offset);

  // After `.`: local candidates
  if (tok && tok.kind === "prefix" && tok.prefix === ".") {
    const seen = new Set<string>();
    const out: CompletionCandidate[] = [];
    for (const s of analysis.symbols) {
      if (s.kind === "local" && !seen.has(s.pname)) {
        seen.add(s.pname);
        out.push({ label: s.pname, kind: "variable", detail: "Local binding candidate" });
      }
    }
    return out;
  }

  // After `,`: global candidates + subroutines
  if (tok && tok.kind === "prefix" && tok.prefix === ",") {
    const seen = new Set<string>();
    const out: CompletionCandidate[] = [];
    for (const s of analysis.symbols) {
      if ((s.kind === "global" || s.kind === "function" || s.kind === "macro") && !seen.has(s.pname)) {
        seen.add(s.pname);
        out.push({ label: s.pname, kind: "variable", detail: `Global ${s.kind}` });
      }
    }
    for (const subr of Object.values(registry.subroutines)) {
      if (!seen.has(subr.name)) {
        seen.add(subr.name);
        out.push({ label: subr.name, kind: "function", detail: subr.kind });
      }
    }
    return out;
  }

  // After `#` or inside hashType
  if (tok && (tok.kind === "hashType" || (tok.kind === "atom" && tok.text === "#"))) {
    return Object.values(registry.types).map((t) => ({
      label: t.name,
      kind: "type",
      detail: `PRIMTYPE ${t.typeprim}`,
      documentation: t.summary,
    }));
  }

  // Inside List (likely argument list): offer modifiers + types + symbols
  if (container && container.kind === "List") {
    const out: CompletionCandidate[] = ARG_MODIFIERS.map((m) => ({
      label: m,
      kind: "modifier",
      detail: "Argument list modifier",
    }));
    for (const t of Object.values(registry.types)) {
      out.push({ label: t.name, kind: "type", detail: `TYPE (${t.typeprim})` });
    }
    return out;
  }

  // Inside Form (head or general position): subroutines + defined functions/macros
  const out: CompletionCandidate[] = [];
  for (const s of analysis.symbols) {
    if (s.kind === "function" || s.kind === "macro") {
      out.push({ label: s.pname, kind: "function", detail: `Workspace ${s.kind}` });
    }
  }
  for (const subr of Object.values(registry.subroutines)) {
    out.push({
      label: subr.name,
      kind: subr.kind === "FSUBR" ? "keyword" : "function",
      detail: `${subr.kind} (${subr.runtime.status})`,
      documentation: subr.summary,
    });
  }
  return out;
}

export function getSignatureHelp(
  analysis: AnalysisResult,
  offset: number,
  registry: MdlRegistry = loadRegistry()
): SignatureHelpInfo | undefined {
  if (analysis.doc.tooLarge) return undefined;
  if (isInsideCommentOrString(analysis, offset)) return undefined;

  // Walk CST down to find innermost Form containing offset
  let cur: CstNode = analysis.doc;
  let innermostForm: CstNode | undefined;
  while (true) {
    let next: CstNode | undefined;
    for (const ch of cur.children) {
      if (offset >= ch.start && offset <= ch.end) {
        if (ch.kind === "Form") innermostForm = ch;
        next = ch;
        break;
      }
    }
    if (!next) break;
    cur = next;
  }

  if (!innermostForm) return undefined;
  const elems = innermostForm.children.filter(
    (c) => c.kind !== "Comment" && c.kind !== "LangLine"
  );
  if (elems.length === 0) return undefined;

  const head = elems[0];
  if (head.kind !== "Atom" || head.token?.kind !== "atom") return undefined;
  const subr = getSubroutine(head.token.pname, registry);
  if (!subr) return undefined;

  // Count CST argument nodes starting strictly before offset
  let activeParameter = 0;
  for (let i = 1; i < elems.length; i++) {
    if (elems[i].end <= offset) {
      activeParameter += 1;
    } else {
      break;
    }
  }

  return {
    label: subr.rawSignature,
    documentation: subr.summary,
    parameters: subr.params.map((p) => ({ label: p.raw })),
    activeParameter: Math.min(activeParameter, Math.max(0, subr.params.length - 1)),
  };
}
