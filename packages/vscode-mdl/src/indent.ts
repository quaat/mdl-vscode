import * as vscode from "vscode";
import {
  DocumentNode,
  innermostOpenContainerAt,
  LineIndex,
  parse,
} from "@mdl-tools/syntax";
import { ParseCache } from "./cache";

export interface IndentEdit {
  line: number;
  oldEndChar: number;
  newIndent: string;
}

function visualColumn(lineText: string, charIdx: number, tabSize: number): number {
  let col = 0;
  for (let i = 0; i < charIdx && i < lineText.length; i++) {
    if (lineText[i] === "\t") {
      col += tabSize - (col % tabSize);
    } else {
      col += 1;
    }
  }
  return col;
}

function formatIndent(columns: number, tabSize: number, insertSpaces: boolean): string {
  if (columns <= 0) return "";
  if (insertSpaces) {
    return " ".repeat(columns);
  }
  const tabs = Math.floor(columns / tabSize);
  const spaces = columns % tabSize;
  return "\t".repeat(tabs) + " ".repeat(spaces);
}

export function computeOnTypeIndent(
  doc: DocumentNode,
  text: string,
  lineIndex: LineIndex,
  line: number,
  tabSize: number,
  insertSpaces: boolean
): IndentEdit | undefined {
  if (doc.tooLarge) return undefined;
  if (line === 0 && (doc.tokens[0]?.kind === "langLine" || text.startsWith("\uFEFF"))) {
    return undefined;
  }
  const lineStartOffset = lineIndex.offsetAt(line, 0);

  // Never alter whitespace after an escaped line break
  if (line > 0) {
    let prevEnd = lineStartOffset;
    if (prevEnd > 0 && text[prevEnd - 1] === "\n") prevEnd -= 1;
    if (prevEnd > 0 && text[prevEnd - 1] === "\r") prevEnd -= 1;
    let bs = 0;
    while (prevEnd - 1 - bs >= 0 && text[prevEnd - 1 - bs] === "\\") {
      bs += 1;
    }
    if ((bs & 1) === 1) return undefined;
  }

  // Never alter whitespace inside a string, character, atom, or Comment CST span (O(log N))
  let lo = 0;
  let hi = doc.tokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const tok = doc.tokens[mid];
    if (lineStartOffset <= tok.start) {
      hi = mid - 1;
    } else if (lineStartOffset > tok.end) {
      lo = mid + 1;
    } else if (lineStartOffset === tok.end) {
      if ((tok.kind === "string" || tok.kind === "character") && tok.unterminated) {
        return undefined;
      }
      lo = mid + 1;
    } else {
      if (tok.kind === "string" || tok.kind === "character" || tok.kind === "atom") {
        return undefined;
      }
      break;
    }
  }
  let curNode = doc.children;
  while (curNode.length > 0) {
    let cLo = 0;
    let cHi = curNode.length - 1;
    let found = undefined;
    while (cLo <= cHi) {
      const mid = (cLo + cHi) >> 1;
      const ch = curNode[mid];
      if (lineStartOffset <= ch.start) cHi = mid - 1;
      else if (lineStartOffset >= ch.end) cLo = mid + 1;
      else {
        found = ch;
        break;
      }
    }
    if (!found) break;
    if (found.kind === "Comment") return undefined;
    curNode = found.children;
  }

  const container = innermostOpenContainerAt(doc, lineStartOffset);
  let targetCol = 0;
  if (container && container.open) {
    const openPos = lineIndex.positionAt(container.open.start);
    const openLineStart = lineIndex.offsetAt(openPos.line, 0);
    const openLineEnd =
      openPos.line + 1 < lineIndex.lineCount
        ? lineIndex.offsetAt(openPos.line + 1, 0)
        : text.length;
    const openLineText = text.slice(openLineStart, openLineEnd);
    targetCol =
      visualColumn(openLineText, openPos.character, tabSize) +
      container.open.text.length;
  }

  const nextLineStart =
    line + 1 < lineIndex.lineCount
      ? lineIndex.offsetAt(line + 1, 0)
      : text.length;
  const lineText = text.slice(lineStartOffset, nextLineStart);
  let wsEnd = 0;
  while (wsEnd < lineText.length && (lineText[wsEnd] === " " || lineText[wsEnd] === "\t")) {
    wsEnd += 1;
  }

  const newIndent = formatIndent(targetCol, tabSize, insertSpaces);
  if (lineText.slice(0, wsEnd) === newIndent) {
    return undefined;
  }
  return { line, oldEndChar: wsEnd, newIndent };
}

export class MdlOnTypeFormattingProvider
  implements vscode.OnTypeFormattingEditProvider
{
  constructor(private readonly cache: ParseCache) {}

  provideOnTypeFormattingEdits(
    document: vscode.TextDocument,
    position: vscode.Position,
    ch: string,
    options: vscode.FormattingOptions
  ): vscode.TextEdit[] {
    if (ch !== "\n") return [];
    const style = vscode.workspace
      .getConfiguration("mdl", document.uri)
      .get<string>("indentation.style", "align");
    if (style !== "align") return [];

    const { doc, lineIndex } = this.cache.get(document);
    const edit = computeOnTypeIndent(
      doc,
      document.getText(),
      lineIndex,
      position.line,
      options.tabSize,
      options.insertSpaces
    );
    if (!edit) return [];

    return [
      vscode.TextEdit.replace(
        new vscode.Range(edit.line, 0, edit.line, edit.oldEndChar),
        edit.newIndent
      ),
    ];
  }
}
