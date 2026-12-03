export * from "./spec";
export * from "./types";
export * from "./lexer";
export * from "./parser";
export * from "./project-racket";

import { CstNode, DocumentNode } from "./types";

export class LineIndex {
  private readonly lineStarts: number[];

  constructor(private readonly text: string) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\n") {
        starts.push(i + 1);
      }
    }
    this.lineStarts = starts;
  }

  get lineCount(): number {
    return this.lineStarts.length;
  }

  positionAt(offset: number): { line: number; character: number } {
    const clamped = Math.max(0, Math.min(offset, this.text.length));
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.lineStarts[mid] <= clamped) lo = mid + 1;
      else hi = mid - 1;
    }
    const line = hi;
    return { line, character: clamped - this.lineStarts[line] };
  }

  offsetAt(line: number, character: number): number {
    const clampedLine = Math.max(0, Math.min(line, this.lineStarts.length - 1));
    const lineStart = this.lineStarts[clampedLine];
    const nextStart =
      clampedLine + 1 < this.lineStarts.length
        ? this.lineStarts[clampedLine + 1]
        : this.text.length;
    return Math.max(lineStart, Math.min(lineStart + character, nextStart));
  }
}

const CONTAINER_KINDS = new Set(["Form", "List", "Vector", "UVector", "Template"]);

/** Iterative lookup of the deepest CST node containing `offset`. */
export function nodeAt(doc: DocumentNode, offset: number): CstNode | undefined {
  let current: CstNode = doc;
  while (true) {
    let found: CstNode | undefined;
    for (const child of current.children) {
      if (offset >= child.start && offset <= child.end) {
        found = child;
        break;
      }
    }
    if (!found) return current === doc ? undefined : current;
    current = found;
  }
}

/** Iterative lookup of the innermost container whose interior covers `offset`. */
export function innermostOpenContainerAt(
  doc: DocumentNode,
  offset: number
): CstNode | undefined {
  let current: CstNode = doc;
  let innermost: CstNode | undefined;
  while (true) {
    let found: CstNode | undefined;
    for (const child of current.children) {
      const openEnd = child.open ? child.open.end : child.start;
      const closeStart = child.close && !child.missingClose ? child.close.start : child.end;
      if (CONTAINER_KINDS.has(child.kind)) {
        if (offset >= openEnd && offset <= closeStart) {
          found = child;
          innermost = child;
          break;
        }
      } else if (offset >= child.start && offset <= child.end) {
        found = child;
        break;
      }
    }
    if (!found) return innermost;
    current = found;
  }
}
