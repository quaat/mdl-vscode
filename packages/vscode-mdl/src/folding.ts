import * as vscode from "vscode";
import { CstNode, DocumentNode, LineIndex } from "@mdl-tools/syntax";
import { ParseCache } from "./cache";

const FOLDABLE_CONTAINERS = new Set(["Form", "List", "Vector", "UVector", "Template"]);

export interface SimpleFoldingRange {
  start: number;
  end: number;
  kind?: "comment" | "region";
}

/** Iterative folding computation over CST (no recursion over depth). */
export function computeFoldingRanges(doc: DocumentNode, lineIndex: LineIndex): SimpleFoldingRange[] {
  if (doc.tooLarge) return [];
  const ranges: SimpleFoldingRange[] = [];
  const stack: CstNode[] = [];
  for (let i = doc.children.length - 1; i >= 0; i--) {
    stack.push(doc.children[i]);
  }

  const commentStartLines: number[] = [];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (FOLDABLE_CONTAINERS.has(node.kind)) {
      if (!node.missingClose && node.close) {
        const startLine = lineIndex.positionAt(node.start).line;
        const endLine = lineIndex.positionAt(node.end).line;
        if (endLine > startLine) {
          ranges.push({ start: startLine, end: endLine });
        }
      }
    } else if (node.kind === "String" && !node.incomplete) {
      const startLine = lineIndex.positionAt(node.start).line;
      const endLine = lineIndex.positionAt(node.end).line;
      if (endLine > startLine) {
        ranges.push({ start: startLine, end: endLine });
      }
    } else if (node.kind === "Comment" && !node.incomplete) {
      const startLine = lineIndex.positionAt(node.start).line;
      const endLine = lineIndex.positionAt(node.end).line;
      if (endLine > startLine) {
        ranges.push({ start: startLine, end: endLine, kind: "comment" });
      } else {
        commentStartLines.push(startLine);
      }
    }

    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]);
    }
  }

  // Group runs of 2+ consecutive single-line comments
  if (commentStartLines.length >= 2) {
    commentStartLines.sort((a, b) => a - b);
    let runStart = commentStartLines[0];
    let runEnd = commentStartLines[0];
    for (let i = 1; i < commentStartLines.length; i++) {
      const line = commentStartLines[i];
      if (line === runEnd) continue;
      if (line === runEnd + 1) {
        runEnd = line;
      } else {
        if (runEnd > runStart) {
          ranges.push({ start: runStart, end: runEnd, kind: "comment" });
        }
        runStart = line;
        runEnd = line;
      }
    }
    if (runEnd > runStart) {
      ranges.push({ start: runStart, end: runEnd, kind: "comment" });
    }
  }

  return ranges;
}

export class MdlFoldingRangeProvider implements vscode.FoldingRangeProvider {
  constructor(private readonly cache: ParseCache) {}

  provideFoldingRanges(document: vscode.TextDocument): vscode.FoldingRange[] {
    const { doc, lineIndex } = this.cache.get(document);
    return computeFoldingRanges(doc, lineIndex).map(
      (r) =>
        new vscode.FoldingRange(
          r.start,
          r.end,
          r.kind === "comment" ? vscode.FoldingRangeKind.Comment : undefined
        )
    );
  }
}
