import {
  CstNode,
  DocumentNode,
  parse,
  RacketAstNode,
  Token,
  toRacketAst,
} from "@mdl-tools/syntax";

export interface FormatTextEdit {
  start: number;
  end: number;
  newText: string;
}

export interface ValidationOutcome {
  ok: boolean;
  reason?: string;
}

export function applyTextEdits(text: string, edits: FormatTextEdit[]): string {
  if (edits.length === 0) return text;
  const parts: string[] = [];
  let cursor = 0;
  for (const e of edits) {
    parts.push(text.slice(cursor, e.start));
    parts.push(e.newText);
    cursor = e.end;
  }
  parts.push(text.slice(cursor));
  return parts.join("");
}

function collectCommentsIterative(doc: DocumentNode, sourceText: string): string[] {
  const out: string[] = [];
  const stack: CstNode[] = [];
  for (let i = doc.children.length - 1; i >= 0; i--) {
    stack.push(doc.children[i]);
  }
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === "Comment") {
      out.push(sourceText.slice(node.start, node.end));
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]);
    }
  }
  return out;
}

function cstStructEqual(a: DocumentNode, b: DocumentNode): boolean {
  const stackA: CstNode[] = [a];
  const stackB: CstNode[] = [b];
  while (stackA.length > 0 && stackB.length > 0) {
    const na = stackA.pop()!;
    const nb = stackB.pop()!;
    if (na.kind !== nb.kind) return false;
    if (Boolean(na.missingClose) !== Boolean(nb.missingClose)) return false;
    if (Boolean(na.incomplete) !== Boolean(nb.incomplete)) return false;
    if (na.open?.bracket !== nb.open?.bracket) return false;
    if (na.close?.bracket !== nb.close?.bracket) return false;
    if (na.prefix?.text !== nb.prefix?.text) return false;
    if (na.token?.kind !== nb.token?.kind || na.token?.text !== nb.token?.text) return false;
    if (na.children.length !== nb.children.length) return false;
    for (let i = na.children.length - 1; i >= 0; i--) {
      stackA.push(na.children[i]);
      stackB.push(nb.children[i]);
    }
  }
  return stackA.length === 0 && stackB.length === 0;
}

function racketAstEqual(a: RacketAstNode[], b: RacketAstNode[]): boolean {
  const stackA: unknown[] = [a];
  const stackB: unknown[] = [b];
  while (stackA.length > 0 && stackB.length > 0) {
    const va = stackA.pop();
    const vb = stackB.pop();
    if (va === vb) continue;
    if (typeof va !== typeof vb || va === null || vb === null) return false;
    if (Array.isArray(va) && Array.isArray(vb)) {
      if (va.length !== vb.length) return false;
      for (let i = va.length - 1; i >= 0; i--) {
        stackA.push(va[i]);
        stackB.push(vb[i]);
      }
      continue;
    }
    if (typeof va === "object" && typeof vb === "object") {
      const oa = va as Record<string, unknown>;
      const ob = vb as Record<string, unknown>;
      const keysA = Object.keys(oa).filter((k) => k !== "line" && k !== "column").sort();
      const keysB = Object.keys(ob).filter((k) => k !== "line" && k !== "column").sort();
      if (keysA.length !== keysB.length) return false;
      for (let i = keysA.length - 1; i >= 0; i--) {
        if (keysA[i] !== keysB[i]) return false;
        stackA.push(oa[keysA[i]]);
        stackB.push(ob[keysB[i]]);
      }
      continue;
    }
    return false;
  }
  return stackA.length === 0 && stackB.length === 0;
}

function nonTriviaTokens(tokens: Token[]): Token[] {
  return tokens.filter((t) => t.kind !== "whitespace");
}

export function validateFormattedOutput(
  originalText: string,
  originalDoc: DocumentNode,
  formattedText: string,
  edits: FormatTextEdit[],
  maxFileSize?: number
): ValidationOutcome {
  // 1. Validate edit ranges are sorted, in-bounds, and non-overlapping
  let prevEnd = 0;
  for (const e of edits) {
    if (e.start < prevEnd || e.start > e.end || e.end > originalText.length) {
      return { ok: false, reason: "Invalid or overlapping edit range." };
    }
    prevEnd = e.end;
  }

  // 2. Re-parse formatted output and ensure no syntax errors or size limit violations
  if (maxFileSize && new TextEncoder().encode(formattedText).length > maxFileSize) {
    return { ok: false, reason: "Formatted output exceeded maxFileSize." };
  }
  const newDoc = parse(formattedText, maxFileSize ? { maxFileSize } : {});
  if (newDoc.tooLarge) {
    return { ok: false, reason: "Formatted output exceeded maxFileSize." };
  }
  if (newDoc.diagnostics.some((d) => d.severity === "error")) {
    return { ok: false, reason: "Formatted output introduced a syntax error." };
  }

  // 3. Non-trivia token sequences and raw spellings must match 1-to-1
  const origToks = nonTriviaTokens(originalDoc.tokens);
  const newToks = nonTriviaTokens(newDoc.tokens);
  if (origToks.length !== newToks.length) {
    return {
      ok: false,
      reason: `Non-trivia token count changed (${origToks.length} -> ${newToks.length}).`,
    };
  }
  for (let i = 0; i < origToks.length; i++) {
    if (origToks[i].kind !== newToks[i].kind || origToks[i].text !== newToks[i].text) {
      return {
        ok: false,
        reason: `Token mismatch at index ${i}: '${origToks[i].text}' -> '${newToks[i].text}'.`,
      };
    }
  }

  // 4. Complete comment objects must be preserved byte-for-byte
  const origComments = collectCommentsIterative(originalDoc, originalText);
  const newComments = collectCommentsIterative(newDoc, formattedText);
  if (origComments.length !== newComments.length) {
    return { ok: false, reason: "Comment object count changed." };
  }
  for (let i = 0; i < origComments.length; i++) {
    if (origComments[i] !== newComments[i]) {
      return { ok: false, reason: `Comment object ${i} modified.` };
    }
  }

  // 5. Structural CST equivalence
  if (!cstStructEqual(originalDoc, newDoc)) {
    return { ok: false, reason: "CST structure changed after formatting." };
  }

  // 6. Reader-projected AST equivalence (for valid reader inputs)
  const origAst = toRacketAst(originalDoc, originalText);
  const newAst = toRacketAst(newDoc, formattedText);
  if (origAst.ok !== newAst.ok) {
    return { ok: false, reason: "Racket AST projection validity changed." };
  }
  if (origAst.ok && !racketAstEqual(origAst.nodes, newAst.nodes)) {
    return { ok: false, reason: "Racket AST projection changed after formatting." };
  }

  return { ok: true };
}
