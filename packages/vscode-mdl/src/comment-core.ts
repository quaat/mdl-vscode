import { CstNode, DocumentNode, LineIndex } from "@mdl-tools/syntax";

export interface TextEditSpec {
  start: number;
  end: number;
  newText: string;
}

export interface SelectionSpec {
  start: number;
  end: number;
  startLine: number;
  endLine: number;
  endCharacter: number;
}

export interface CommentToggleResult {
  edits: TextEditSpec[];
  errorMessage?: string;
  infoMessage?: string;
}

const LEAF_KINDS = new Set(["String", "Character", "Number", "Atom"]);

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

function findChildCovering(children: CstNode[], offset: number): CstNode | undefined {
  let lo = 0;
  let hi = children.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const ch = children[mid];
    if (offset < ch.start) {
      hi = mid - 1;
    } else if (offset >= ch.end) {
      lo = mid + 1;
    } else {
      return ch;
    }
  }
  return undefined;
}

function findCursorTarget(
  doc: DocumentNode,
  lineIndex: LineIndex,
  sel: SelectionSpec
): CstNode | undefined {
  const offset = sel.start;
  // Walk down to see if cursor is inside a Comment or top-level object
  const top = findChildCovering(doc.children, offset);
  if (top && top.kind !== "LangLine" && top.kind !== "Error") {
    // If cursor is inside a Comment (at any depth), find the innermost Comment or top-level object?
    // If cursor is inside a container (e.g. <DEFINE ...>), target the child on cursor line if cursor is inside it,
    // or the top-level object if on its opening/closing line.
    let current: CstNode = top;
    while (true) {
      if (current.kind === "Comment") {
        return current;
      }
      const child = findChildCovering(current.children, offset);
      if (!child || child.kind === "LangLine" || child.kind === "Error") {
        return current;
      }
      // If cursor is on the same line as current's start, target current (the outer object on that line)
      if (lineIndex.positionAt(current.start).line === sel.startLine) {
        return current;
      }
      current = child;
    }
  }

  // Cursor is on whitespace/EOL: find first node starting on sel.startLine (iterative DFS)
  const stack: CstNode[] = [];
  for (let i = doc.children.length - 1; i >= 0; i--) {
    stack.push(doc.children[i]);
  }
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n.kind === "LangLine" || n.kind === "Error") continue;
    const nStartLine = lineIndex.positionAt(n.start).line;
    if (nStartLine === sel.startLine) {
      return n;
    }
    const nEndLine = lineIndex.positionAt(Math.max(n.start, n.end - 1)).line;
    if (sel.startLine >= nStartLine && sel.startLine <= nEndLine) {
      for (let i = n.children.length - 1; i >= 0; i--) {
        stack.push(n.children[i]);
      }
    }
  }
  return undefined;
}

function slicesLeafPartially(doc: DocumentNode, selStart: number, selEnd: number): boolean {
  // Check if selStart or selEnd falls strictly inside a leaf token (String, Atom, Number, Character)
  // without the selection covering the whole leaf.
  const checkOffset = (off: number): boolean => {
    let cur: CstNode = doc;
    while (true) {
      const ch = findChildCovering(cur.children, off);
      if (!ch) return false;
      if (LEAF_KINDS.has(ch.kind)) {
        if (off > ch.start && off < ch.end && !(selStart <= ch.start && selEnd >= ch.end)) {
          // Allow multi-line string selection only if it covers the whole string; partial string slice is refused
          return true;
        }
        return false;
      }
      cur = ch;
    }
  };
  return checkOffset(selStart) || (selEnd > selStart && checkOffset(selEnd));
}

export function computeObjectCommentEdits(
  doc: DocumentNode,
  lineIndex: LineIndex,
  selections: SelectionSpec[],
  languageId = "mdl"
): CommentToggleResult {
  if (languageId !== "mdl") {
    return { edits: [], infoMessage: "Object commenting is only available in MDL files." };
  }
  if (doc.tooLarge) {
    return { edits: [], infoMessage: "File exceeds mdl.maxFileSize; commenting disabled." };
  }

  const targetByStart = new Map<number, CstNode>();

  for (const sel of selections) {
    if (sel.start === sel.end) {
      const t = findCursorTarget(doc, lineIndex, sel);
      if (t) targetByStart.set(t.start, t);
      continue;
    }

    if (slicesLeafPartially(doc, sel.start, sel.end)) {
      return {
        edits: [],
        errorMessage: "Cannot toggle comment on a partial token selection.",
      };
    }

    let endLine = sel.endLine;
    if (endLine > sel.startLine && sel.endCharacter === 0) {
      endLine -= 1;
    }

    const stack: CstNode[] = [];
    for (let i = doc.children.length - 1; i >= 0; i--) {
      stack.push(doc.children[i]);
    }
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.kind === "LangLine" || node.kind === "Error") continue;
      const startLine = lineIndex.positionAt(node.start).line;
      const endNodeLine = lineIndex.positionAt(Math.max(node.start, node.end - 1)).line;

      if (endNodeLine < sel.startLine || startLine > endLine) {
        continue;
      }
      if (startLine >= sel.startLine && startLine <= endLine) {
        targetByStart.set(node.start, node);
        continue; // Maximal
      }
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i]);
      }
    }
  }

  const candidates = [...targetByStart.values()].sort((a, b) => a.start - b.start);
  if (candidates.length === 0) {
    return { edits: [], infoMessage: "No MDL object found on selected lines." };
  }

  // Refuse overlapping/nested targets from multiple selections
  for (let i = 1; i < candidates.length; i++) {
    if (candidates[i].start < candidates[i - 1].end) {
      return {
        edits: [],
        errorMessage: "Cannot toggle comments on overlapping or nested selections.",
      };
    }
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
      edits.push({ start: c.start, end: c.start + 1, newText: "" });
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
