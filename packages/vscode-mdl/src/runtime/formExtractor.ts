import { analyzeDocument } from "@mdl-tools/analysis";
import { CstNode, parse } from "@mdl-tools/syntax";

export type FormExtractionResult =
  | {
      ok: true;
      source: string;
      startOffset: number;
      endOffset: number;
    }
  | {
      ok: false;
      code:
        | "READER_CUSTOMIZATION"
        | "TOO_LARGE"
        | "SYNTAX_ERROR"
        | "NO_FORM_AT_CURSOR";
      reason: string;
    };

function hasNodeSyntaxError(node: CstNode): boolean {
  if (node.kind === "Error" || node.missingClose || node.incomplete) {
    return true;
  }
  for (const child of node.children) {
    if (hasNodeSyntaxError(child)) return true;
  }
  return false;
}

function findTopLevelNodeAt(children: CstNode[], offset: number): CstNode | undefined {
  for (const child of children) {
    if (child.kind === "Comment" || child.kind === "LangLine") continue;
    if (offset >= child.start && offset < child.end) {
      return child;
    }
  }
  if (offset > 0) {
    const prev = offset - 1;
    for (const child of children) {
      if (child.kind === "Comment" || child.kind === "LangLine") continue;
      if (prev >= child.start && prev < child.end) {
        return child;
      }
    }
  }
  return undefined;
}

export function extractCurrentForm(text: string, offset: number): FormExtractionResult {
  const analysis = analyzeDocument(text);
  if (analysis.doc.tooLarge) {
    return {
      ok: false,
      code: "TOO_LARGE",
      reason: "Document exceeds maxFileSize; select the exact text and use MDL: Evaluate Selection.",
    };
  }
  if (analysis.readerUncertain) {
    return {
      ok: false,
      code: "READER_CUSTOMIZATION",
      reason:
        "Document customizes READ-TABLE/PARSE-TABLE; select the exact text and use MDL: Evaluate Selection.",
    };
  }

  const clampedOffset = Math.max(0, Math.min(offset, text.length));
  const target = findTopLevelNodeAt(analysis.doc.children, clampedOffset);
  if (!target) {
    return {
      ok: false,
      code: "NO_FORM_AT_CURSOR",
      reason: "No MDL form found at cursor.",
    };
  }

  if (hasNodeSyntaxError(target)) {
    return {
      ok: false,
      code: "SYNTAX_ERROR",
      reason: "MDL form at cursor has a syntax error or unclosed delimiter.",
    };
  }

  const overlappingError = analysis.doc.diagnostics.find(
    (d) =>
      d.severity === "error" &&
      d.end > target.start &&
      d.start < target.end
  );
  if (overlappingError) {
    return {
      ok: false,
      code: "SYNTAX_ERROR",
      reason: overlappingError.message,
    };
  }

  return {
    ok: true,
    source: text.slice(target.start, target.end),
    startOffset: target.start,
    endOffset: target.end,
  };
}

export function isIncompleteMdlInput(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  const doc = parse(text);
  for (const diag of doc.diagnostics) {
    if (
      diag.code === "MDL-SYN-001" ||
      diag.code === "MDL-SYN-002" ||
      diag.code === "MDL-SYN-008"
    ) {
      return true;
    }
  }
  return doc.children.some((c) => hasNodeSyntaxError(c));
}
