/**
 * Editor-independent MDL form extraction and listener-input classification.
 *
 * These helpers never evaluate MDL. They use the shared CST parser
 * (`@mdl-tools/syntax`) and the static analysis reader-customization check
 * (`analyzeDocument().readerUncertain`) to decide form boundaries. Whenever the
 * boundary cannot be determined safely (custom READ-TABLE / PARSE-TABLE,
 * oversized documents, syntax errors) they refuse instead of guessing, so the
 * caller can fall back to sending an exact user selection to MDL-Racket, which
 * remains the authoritative reader.
 *
 * Offsets are JavaScript string offsets (UTF-16 code units).
 */
import { CstNode, DiagnosticCode, parse } from "@mdl-tools/syntax";
import { analyzeDocument } from "./analyze";

export type FormExtractionResult =
  | {
      ok: true;
      source: string;
      startOffset: number;
      endOffset: number;
    }
  | {
      ok: false;
      code: "READER_CUSTOMIZATION" | "TOO_LARGE" | "SYNTAX_ERROR" | "NO_FORM_AT_CURSOR";
      reason: string;
    };

const SELECT_EXACT_TEXT_HINT = "select the exact text and evaluate the selection instead";

function isTrivia(node: CstNode): boolean {
  return node.kind === "Comment" || node.kind === "LangLine";
}

// Tree walks are iterative: listener input may contain arbitrarily deep
// nesting or long prefix chains, which must not overflow the stack.
function hasNodeSyntaxError(root: CstNode): boolean {
  const stack: CstNode[] = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (node.kind === "Error" || node.missingClose || node.incomplete) {
      return true;
    }
    for (const child of node.children) stack.push(child);
  }
  return false;
}

function findTopLevelNodeAt(children: CstNode[], offset: number): CstNode | undefined {
  for (const child of children) {
    if (isTrivia(child)) continue;
    if (offset >= child.start && offset < child.end) {
      return child;
    }
  }
  if (offset > 0) {
    const prev = offset - 1;
    for (const child of children) {
      if (isTrivia(child)) continue;
      if (prev >= child.start && prev < child.end) {
        return child;
      }
    }
  }
  return undefined;
}

type AnalysisGate =
  | { ok: true; children: CstNode[]; errorRanges: Array<{ start: number; end: number; message: string }> }
  | Extract<FormExtractionResult, { ok: false }>;

function gateDocument(text: string): AnalysisGate {
  const analysis = analyzeDocument(text);
  if (analysis.doc.tooLarge) {
    return {
      ok: false,
      code: "TOO_LARGE",
      reason: `Document exceeds the maximum analyzable size; ${SELECT_EXACT_TEXT_HINT}.`,
    };
  }
  if (analysis.readerUncertain) {
    return {
      ok: false,
      code: "READER_CUSTOMIZATION",
      reason: `Document customizes READ-TABLE/PARSE-TABLE, so form boundaries cannot be determined statically; ${SELECT_EXACT_TEXT_HINT}.`,
    };
  }
  return {
    ok: true,
    children: analysis.doc.children,
    errorRanges: analysis.doc.diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => ({ start: d.start, end: d.end, message: d.message })),
  };
}

function validateTarget(
  text: string,
  target: CstNode,
  errorRanges: Array<{ start: number; end: number; message: string }>
): FormExtractionResult {
  if (hasNodeSyntaxError(target)) {
    return {
      ok: false,
      code: "SYNTAX_ERROR",
      reason: "MDL form has a syntax error or unclosed delimiter.",
    };
  }
  const overlapping = errorRanges.find((d) => d.end > target.start && d.start < target.end);
  if (overlapping) {
    return { ok: false, code: "SYNTAX_ERROR", reason: overlapping.message };
  }
  return {
    ok: true,
    source: text.slice(target.start, target.end),
    startOffset: target.start,
    endOffset: target.end,
  };
}

/**
 * Extract the top-level MDL form that contains `offset` (or ends immediately
 * before it).
 */
export function extractCurrentForm(text: string, offset: number): FormExtractionResult {
  const gate = gateDocument(text);
  if (!gate.ok) return gate;

  const clampedOffset = Math.max(0, Math.min(offset, text.length));
  const target = findTopLevelNodeAt(gate.children, clampedOffset);
  if (!target) {
    return {
      ok: false,
      code: "NO_FORM_AT_CURSOR",
      reason: "No MDL form found at cursor.",
    };
  }
  return validateTarget(text, target, gate.errorRanges);
}

function outermostNodeEndingAt(roots: CstNode[], end: number): CstNode | undefined {
  let nodes: CstNode[] | undefined = roots;
  while (nodes) {
    const level: CstNode[] = nodes;
    nodes = undefined;
    for (const node of level) {
      if (node.start >= end) break;
      if (node.end === end) return node;
      if (node.start < end && node.end > end) {
        nodes = node.children;
        break;
      }
    }
  }
  return undefined;
}

function skipWhitespaceBackward(text: string, offset: number): number {
  let q = offset;
  while (q > 0 && /\s/.test(text[q - 1])) q--;
  return q;
}

/**
 * Extract the complete MDL object that ends immediately before `offset`
 * (ignoring intervening whitespace and MDL `;` comments), analogous to Lisp
 * "evaluate last expression". The object may be nested inside an enclosing
 * form; the outermost object ending at that position is selected (so `.X`
 * rather than `X`, and `<A <B>>` rather than `<B>`).
 */
export function extractPrecedingForm(text: string, offset: number): FormExtractionResult {
  const gate = gateDocument(text);
  if (!gate.ok) return gate;

  let q = skipWhitespaceBackward(text, Math.max(0, Math.min(offset, text.length)));
  for (;;) {
    if (q === 0) break;
    const node = outermostNodeEndingAt(gate.children, q);
    if (!node) break;
    if (node.kind === "LangLine") break;
    if (node.kind === "Comment") {
      q = skipWhitespaceBackward(text, node.start);
      continue;
    }
    return validateTarget(text, node, gate.errorRanges);
  }
  return {
    ok: false,
    code: "NO_FORM_AT_CURSOR",
    reason: "No complete MDL object ends before the cursor.",
  };
}

export type ListenerInputClassification =
  | { kind: "empty" }
  | { kind: "incomplete"; reason: string }
  | {
      kind: "complete";
      /** The input starts with a `#lang` line (module source, not listener source). */
      langLine: boolean;
      /**
       * The input customizes the reader, so completeness could not be predicted;
       * the input is treated as complete and MDL-Racket's reader decides.
       */
      readerUncertain: boolean;
    };

const EOF_INCOMPLETE_CODES: ReadonlySet<DiagnosticCode> = new Set<DiagnosticCode>([
  "MDL-SYN-001", // unterminated string
  "MDL-SYN-002", // unclosed container at end of input
  "MDL-SYN-008", // unterminated escape / CHARACTER literal
]);

const NEVER_COMPLETABLE_CODES: ReadonlySet<DiagnosticCode> = new Set<DiagnosticCode>([
  "MDL-SYN-003", // stray closing delimiter
  "MDL-SYN-005", // mismatched closing delimiter
]);

function incompleteAtEnd(roots: CstNode[], effectiveEnd: number): CstNode | undefined {
  let nodes: CstNode[] | undefined = roots;
  while (nodes) {
    const level: CstNode[] = nodes;
    nodes = undefined;
    for (let i = level.length - 1; i >= 0; i--) {
      const node = level[i];
      if (node.end < effectiveEnd) return undefined;
      if (node.start >= effectiveEnd) continue;
      if (node.missingClose || node.incomplete) return node;
      nodes = node.children;
      break;
    }
  }
  return undefined;
}

/**
 * Cheap superset test for reader customization: `analyzeDocument` only sets
 * `readerUncertain` for SET/SETG/BIND/PUT on the atoms READ-TABLE or
 * PARSE-TABLE, so text that cannot spell either name (ignoring case and `\`
 * escapes) cannot customize the reader and the full analysis is skipped.
 */
function mayCustomizeReader(text: string): boolean {
  const unescaped = text.includes("\\") ? text.replace(/\\/g, "") : text;
  return /(?:READ|PARSE)-TABLE/i.test(unescaped);
}

/**
 * Decide whether interactive listener input is complete enough to send to the
 * MDL reader.
 *
 * - Input that ends inside an unclosed container, string, CHARACTER literal,
 *   or after a prefix/comment marker still waiting for its object is
 *   `incomplete`: more lines can complete it.
 * - Input with a stray or mismatched closing delimiter can never be completed
 *   by appending text, so it is `complete` and the authoritative MDL-Racket
 *   reader reports the error (instead of waiting forever).
 * - Input that customizes READ-TABLE/PARSE-TABLE is treated as `complete`
 *   (conservative fallback: no prediction is attempted).
 */
export function classifyListenerInput(text: string): ListenerInputClassification {
  const trimmedEnd = text.replace(/\s+$/u, "");
  if (trimmedEnd.trim().length === 0) return { kind: "empty" };

  const doc = parse(text);
  const langLine = doc.children.some((c) => c.kind === "LangLine");
  if (doc.tooLarge) {
    return { kind: "complete", langLine, readerUncertain: true };
  }
  if (mayCustomizeReader(text) && analyzeDocument(text).readerUncertain) {
    return { kind: "complete", langLine, readerUncertain: true };
  }
  if (doc.diagnostics.some((d) => NEVER_COMPLETABLE_CODES.has(d.code))) {
    return { kind: "complete", langLine, readerUncertain: false };
  }
  const eofDiag = doc.diagnostics.find((d) => EOF_INCOMPLETE_CODES.has(d.code));
  if (eofDiag) {
    return { kind: "incomplete", reason: eofDiag.message };
  }
  const pending = incompleteAtEnd(doc.children, trimmedEnd.length);
  if (pending) {
    return { kind: "incomplete", reason: `${pending.kind} is waiting for more input` };
  }
  return { kind: "complete", langLine, readerUncertain: false };
}

/** True when more input lines could complete `text` (see `classifyListenerInput`). */
export function isIncompleteMdlInput(text: string): boolean {
  return classifyListenerInput(text).kind === "incomplete";
}
