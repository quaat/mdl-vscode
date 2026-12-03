import * as vscode from "vscode";
import { CstNode, DocumentNode, LineIndex, parse } from "@mdl-tools/syntax";
import { ParseCache } from "./cache";

export interface TextEditSpec {
  start: number;
  end: number;
  newText: string;
}

export interface SelectionRange {
  startLine: number;
  endLine: number;
  endCharacter: number;
}

export interface CommentToggleResult {
  edits: TextEditSpec[];
  errorMessage?: string;
  infoMessage?: string;
}

function isCommentOfString(node: CstNode): boolean {
  if (node.kind !== "Comment") return false;
  return node.children.some((c) => c.kind === "String");
}

function hasIncompleteDescendant(root: CstNode): boolean {
  const stack: CstNode[] = [root];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n.incomplete || n.missingClose || n.kind === "Error") return true;
    for (let i = 0; i < n.children.length; i++) {
      stack.push(n.children[i]);
    }
  }
  return false;
}

export function computeObjectCommentEdits(
  doc: DocumentNode,
  lineIndex: LineIndex,
  selections: SelectionRange[]
): CommentToggleResult {
  if (doc.tooLarge) {
    return { edits: [], infoMessage: "File exceeds mdl.maxFileSize; commenting disabled." };
  }

  const selectedLines = new Set<number>();
  for (const sel of selections) {
    let endLine = sel.endLine;
    if (endLine > sel.startLine && sel.endCharacter === 0) {
      endLine -= 1;
    }
    for (let l = sel.startLine; l <= endLine; l++) {
      selectedLines.add(l);
    }
  }

  // Collect maximal candidate nodes starting on selected lines (iterative DFS)
  const candidates: CstNode[] = [];
  const stack: CstNode[] = [];
  for (let i = doc.children.length - 1; i >= 0; i--) {
    stack.push(doc.children[i]);
  }

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === "LangLine" || node.kind === "Error") {
      continue;
    }
    if (node.kind === "Comment" && isCommentOfString(node)) {
      // String comments are never targets
      continue;
    }

    const startLine = lineIndex.positionAt(node.start).line;
    if (selectedLines.has(startLine)) {
      // Maximal: do not descend into children
      candidates.push(node);
      continue;
    }

    // Descend only if node spans any selected line
    const endLine = lineIndex.positionAt(node.end).line;
    let spans = false;
    for (const l of selectedLines) {
      if (l >= startLine && l <= endLine) {
        spans = true;
        break;
      }
    }
    if (spans) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i]);
      }
    }
  }

  if (candidates.length === 0) {
    return { edits: [], infoMessage: "No MDL object found on selected lines." };
  }

  for (const cand of candidates) {
    if (hasIncompleteDescendant(cand)) {
      return {
        edits: [],
        errorMessage: "Cannot toggle comment on an incomplete MDL object.",
      };
    }
  }

  const allComments = candidates.every((c) => c.kind === "Comment");
  const edits: TextEditSpec[] = [];

  if (allComments) {
    for (const c of candidates) {
      const payload = c.children.find((ch) => ch.kind !== "Comment");
      const hasNestedComment = c.children.some((ch) => ch.kind === "Comment");
      const deleteEnd =
        !hasNestedComment && payload ? payload.start : c.start + 1;
      edits.push({ start: c.start, end: deleteEnd, newText: "" });
    }
  } else {
    for (const c of candidates) {
      if (c.kind !== "Comment") {
        edits.push({ start: c.start, end: c.start, newText: ";" });
      }
    }
  }

  return { edits };
}

export function registerToggleObjectComment(
  context: vscode.ExtensionContext,
  cache: ParseCache
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "mdl.toggleObjectComment",
      async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;
        const { doc, lineIndex } = cache.get(editor.document);
        const sels: SelectionRange[] = editor.selections.map((s) => ({
          startLine: s.start.line,
          endLine: s.end.line,
          endCharacter: s.end.character,
        }));
        const result = computeObjectCommentEdits(doc, lineIndex, sels);
        if (result.errorMessage) {
          void vscode.window.showWarningMessage(result.errorMessage);
          return;
        }
        if (result.infoMessage) {
          void vscode.window.showInformationMessage(result.infoMessage);
          return;
        }
        if (result.edits.length === 0) return;

        await editor.edit((editBuilder) => {
          for (const e of result.edits) {
            const startPos = editor.document.positionAt(e.start);
            const endPos = editor.document.positionAt(e.end);
            if (e.start === e.end) {
              editBuilder.insert(startPos, e.newText);
            } else {
              editBuilder.replace(new vscode.Range(startPos, endPos), e.newText);
            }
          }
        });
      }
    )
  );
}
