import {
  CstNode,
  DocumentNode,
  LineIndex,
  parse,
  Token,
} from "@mdl-tools/syntax";
import {
  DEFAULT_FORMATTER_CONFIG,
  FormatterConfig,
  validateFormatterConfig,
} from "./config";
import { applyTextEdits, FormatTextEdit, validateFormattedOutput } from "./validate";

export type FormatStatus =
  | "formatted"
  | "unchanged"
  | "abstained"
  | "validation-failed";

export interface FormatResult {
  status: FormatStatus;
  changed: boolean;
  text: string;
  edits: FormatTextEdit[];
  code?: string;
  reason?: string;
  hasReadTimeEvaluation: boolean;
}

const BODY_FORMS = new Set([
  "DEFINE",
  "DEFMAC",
  "FUNCTION",
  "PROG",
  "REPEAT",
  "BIND",
  "UNWIND",
]);
const READER_CUSTOMIZATION_ATOMS = new Set(["READ-TABLE", "PARSE-TABLE"]);

function isContainerNode(node: CstNode): boolean {
  return (
    node.kind === "Form" ||
    node.kind === "Segment" ||
    node.kind === "List" ||
    node.kind === "Vector" ||
    node.kind === "UVector" ||
    node.kind === "Template"
  );
}

function nonTriviaChildren(node: CstNode): CstNode[] {
  return node.children.filter((c) => c.kind !== "Comment" && c.kind !== "LangLine");
}

function checkAbstention(doc: DocumentNode): { code: string; reason: string } | undefined {
  if (doc.tooLarge) {
    return {
      code: "MDL-FMT-TOO-LARGE",
      reason: "File exceeds maxFileSize or token cap.",
    };
  }
  if (doc.diagnostics.some((d) => d.severity === "error")) {
    return {
      code: "MDL-FMT-SYNTAX-ERROR",
      reason: "Document contains syntax errors; abstaining from formatting.",
    };
  }

  const stack: CstNode[] = [doc];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.missingClose || node.incomplete) {
      return {
        code: "MDL-FMT-SYNTAX-ERROR",
        reason: "Document contains incomplete or unclosed constructs; abstaining from formatting.",
      };
    }
    if (node.kind === "Form") {
      const elems = nonTriviaChildren(node);
      if (elems.length >= 2) {
        const head = elems[0];
        if (head.kind === "Atom" && head.token?.kind === "atom") {
          const hName = head.token.pname;
          const unqualified =
            head.token.trailers.length === 0 ||
            (head.token.trailers.length === 1 && head.token.trailers[0] === "");
          if (unqualified) {
            if (hName === "SET" || hName === "SETG" || hName === "BIND") {
              const target = elems[1];
              if (
                target.kind === "Atom" &&
                target.token?.kind === "atom" &&
                READER_CUSTOMIZATION_ATOMS.has(target.token.pname)
              ) {
                return {
                  code: "MDL-FMT-READER-CUSTOMIZED",
                  reason: `Document customizes ${target.token.pname}; abstaining from formatting.`,
                };
              }
            } else if (
              hName === "PUT" &&
              (elems[1].kind === "LVal" || elems[1].kind === "GVal")
            ) {
              const inner = nonTriviaChildren(elems[1])[0];
              if (
                inner?.kind === "Atom" &&
                inner.token?.kind === "atom" &&
                READER_CUSTOMIZATION_ATOMS.has(inner.token.pname)
              ) {
                return {
                  code: "MDL-FMT-READER-CUSTOMIZED",
                  reason: `Document mutates ${inner.token.pname}; abstaining from formatting.`,
                };
              }
            }
          }
        }
      }
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]);
    }
  }
  return undefined;
}

function tokenCovering(tokens: Token[], offset: number): Token | undefined {
  let lo = 0;
  let hi = tokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const tok = tokens[mid];
    if (offset <= tok.start) {
      hi = mid - 1;
    } else if (offset >= tok.end) {
      lo = mid + 1;
    } else {
      return tok;
    }
  }
  return undefined;
}

function isStrictlyInsideProtectedSpan(
  doc: DocumentNode,
  offset: number
): boolean {
  const tok = tokenCovering(doc.tokens, offset);
  if (
    tok &&
    (tok.kind === "string" ||
      tok.kind === "character" ||
      tok.kind === "atom" ||
      tok.kind === "hashType" ||
      tok.kind === "number" ||
      tok.kind === "langLine")
  ) {
    return true;
  }

  // Iterative descent to check if strictly inside a Comment CST node
  let cur: CstNode = doc;
  while (true) {
    const children = cur.children;
    let lo = 0;
    let hi = children.length - 1;
    let found: CstNode | undefined;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const ch = children[mid];
      if (offset <= ch.start) {
        hi = mid - 1;
      } else if (offset >= ch.end) {
        lo = mid + 1;
      } else {
        found = ch;
        break;
      }
    }
    if (!found) return false;
    if (found.kind === "Comment") return true;
    cur = found;
  }
}

function enclosingContainerAt(doc: DocumentNode, offset: number): CstNode | undefined {
  let cur: CstNode = doc;
  let innermost: CstNode | undefined;
  while (true) {
    const children = cur.children;
    let lo = 0;
    let hi = children.length - 1;
    let found: CstNode | undefined;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const ch = children[mid];
      if (offset < ch.start) {
        hi = mid - 1;
      } else if (offset >= ch.end) {
        lo = mid + 1;
      } else {
        found = ch;
        break;
      }
    }
    if (!found) break;
    if (isContainerNode(found) && (!found.open || offset >= found.open.end)) {
      innermost = found;
    }
    cur = found;
  }
  return innermost;
}

function formatIndentString(columns: number, indentSize: number, useTabs: boolean): string {
  if (columns <= 0) return "";
  if (!useTabs) {
    return " ".repeat(columns);
  }
  const tabs = Math.floor(columns / indentSize);
  const spaces = columns % indentSize;
  return "\t".repeat(tabs) + " ".repeat(spaces);
}

function computeVisualColumn(
  text: string,
  lineStart: number,
  targetOffset: number,
  lineIndentCols: number,
  wsEndOffset: number,
  tabSize: number
): number {
  if (targetOffset <= wsEndOffset) {
    return lineIndentCols;
  }
  let col = lineIndentCols;
  for (let i = wsEndOffset; i < targetOffset && i < text.length; i++) {
    if (text[i] === "\t") {
      col += tabSize - (col % tabSize);
    } else {
      col += 1;
    }
  }
  return col;
}

function isOffsetInWhitespaceToken(doc: DocumentNode, offset: number): boolean {
  const tokens = doc.tokens;
  let lo = 0;
  let hi = tokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const tok = tokens[mid];
    if (offset < tok.start) {
      hi = mid - 1;
    } else if (offset >= tok.end) {
      lo = mid + 1;
    } else {
      return tok.kind === "whitespace";
    }
  }
  return false;
}

function computeLineEdits(
  text: string,
  doc: DocumentNode,
  cfg: FormatterConfig,
  range?: { startOffset: number; endOffset: number }
): FormatTextEdit[] {
  const lineIndex = new LineIndex(text);
  const lineCount = lineIndex.lineCount;
  const lineIndentCols = new Int32Array(lineCount);
  const lineWsEndOffset = new Int32Array(lineCount);
  const edits: FormatTextEdit[] = [];

  for (let line = 0; line < lineCount; line++) {
    const rawLineStart = lineIndex.offsetAt(line, 0);
    // Preserve UTF-8 BOM at offset 0
    const lineStart = line === 0 && text.startsWith("\uFEFF") ? 1 : rawLineStart;
    const nextLineStart =
      line + 1 < lineCount ? lineIndex.offsetAt(line + 1, 0) : text.length;
    let contentEnd = nextLineStart;
    if (contentEnd > lineStart && text[contentEnd - 1] === "\n") contentEnd -= 1;
    if (contentEnd > lineStart && text[contentEnd - 1] === "\r") contentEnd -= 1;

    // Measure existing leading whitespace
    let wsEnd = lineStart;
    while (wsEnd < contentEnd && (text[wsEnd] === " " || text[wsEnd] === "\t")) {
      wsEnd += 1;
    }
    lineWsEndOffset[line] = wsEnd;

    const existingCol = (() => {
      let c = 0;
      for (let i = lineStart; i < wsEnd; i++) {
        c += text[i] === "\t" ? cfg.indentSize - (c % cfg.indentSize) : 1;
      }
      return c;
    })();
    lineIndentCols[line] = existingCol;

    // Never touch #lang mdl line or lines whose start is inside protected tokens/comments
    if (line === 0 && doc.tokens[0]?.kind === "langLine") {
      continue;
    }
    if (isStrictlyInsideProtectedSpan(doc, lineStart)) {
      continue;
    }

    const inRange =
      !range || (rawLineStart >= range.startOffset && contentEnd <= range.endOffset);

    let targetCol = 0;
    const isBlankLine = wsEnd === contentEnd;

    if (!isBlankLine) {
      const container = enclosingContainerAt(doc, wsEnd);
      if (container && container.open) {
        const openPos = lineIndex.positionAt(container.open.start);
        const openLine = openPos.line;
        const openCol = computeVisualColumn(
          text,
          lineIndex.offsetAt(openLine, 0),
          container.open.start,
          lineIndentCols[openLine],
          lineWsEndOffset[openLine],
          cfg.indentSize
        );

        if (container.close && wsEnd === container.close.start) {
          targetCol = openCol;
        } else {
          const elems = nonTriviaChildren(container);
          const head = elems[0];
          const headAtom =
            head?.kind === "Atom" && head.token?.kind === "atom" ? head.token : undefined;
          const headName =
            headAtom &&
            (headAtom.trailers.length === 0 ||
              (headAtom.trailers.length === 1 && headAtom.trailers[0] === ""))
              ? headAtom.pname
              : undefined;

          if (container.kind === "Form" && headName && BODY_FORMS.has(headName)) {
            targetCol = openCol + cfg.indentSize;
          } else if (container.kind === "Form" && headName === "COND") {
            const firstClause = elems[1];
            if (firstClause && lineIndex.positionAt(firstClause.start).line === openLine) {
              targetCol = computeVisualColumn(
                text,
                lineIndex.offsetAt(openLine, 0),
                firstClause.start,
                lineIndentCols[openLine],
                lineWsEndOffset[openLine],
                cfg.indentSize
              );
            } else {
              targetCol = openCol + cfg.indentSize;
            }
          } else if (head && lineIndex.positionAt(head.start).line === openLine) {
            if (
              container.kind === "Form" &&
              elems.length >= 2 &&
              lineIndex.positionAt(elems[1].start).line === openLine
            ) {
              targetCol = computeVisualColumn(
                text,
                lineIndex.offsetAt(openLine, 0),
                elems[1].start,
                lineIndentCols[openLine],
                lineWsEndOffset[openLine],
                cfg.indentSize
              );
            } else {
              targetCol = openCol + container.open.text.length;
            }
          } else {
            targetCol = openCol + cfg.indentSize;
          }
        }
      }
    }

    if (inRange) {
      lineIndentCols[line] = targetCol;
      const newIndent = isBlankLine
        ? ""
        : formatIndentString(targetCol, cfg.indentSize, cfg.useTabs);
      if (text.slice(lineStart, wsEnd) !== newIndent) {
        edits.push({ start: lineStart, end: wsEnd, newText: newIndent });
      }

      // Trim trailing spaces/tabs only when the characters belong to a whitespace token
      if (!isBlankLine && !isStrictlyInsideProtectedSpan(doc, contentEnd)) {
        let trimStart = contentEnd;
        while (
          trimStart > wsEnd &&
          (text[trimStart - 1] === " " || text[trimStart - 1] === "\t") &&
          isOffsetInWhitespaceToken(doc, trimStart - 1)
        ) {
          trimStart -= 1;
        }
        if (trimStart < contentEnd) {
          edits.push({ start: trimStart, end: contentEnd, newText: "" });
        }
      }
    }
  }

  return edits;
}

function runFormat(
  text: string,
  opts?: Partial<FormatterConfig>,
  range?: { startOffset: number; endOffset: number }
): FormatResult {
  const validated = validateFormatterConfig(opts ?? {});
  const cfg: FormatterConfig = validated.valid
    ? validated.config
    : { ...DEFAULT_FORMATTER_CONFIG };

  const doc = parse(text, cfg.maxFileSize ? { maxFileSize: cfg.maxFileSize } : {});
  const abstention = checkAbstention(doc);
  if (abstention) {
    return {
      status: "abstained",
      changed: false,
      text,
      edits: [],
      code: abstention.code,
      reason: abstention.reason,
      hasReadTimeEvaluation: doc.hasReadTimeEvaluation,
    };
  }

  const edits = computeLineEdits(text, doc, cfg, range);
  if (edits.length === 0) {
    return {
      status: "unchanged",
      changed: false,
      text,
      edits: [],
      hasReadTimeEvaluation: doc.hasReadTimeEvaluation,
    };
  }

  const formattedText = applyTextEdits(text, edits);
  const check = validateFormattedOutput(text, doc, formattedText, edits, cfg.maxFileSize);
  if (!check.ok) {
    return {
      status: "validation-failed",
      changed: false,
      text,
      edits: [],
      code: "MDL-FMT-VALIDATION-FAILED",
      reason: check.reason,
      hasReadTimeEvaluation: doc.hasReadTimeEvaluation,
    };
  }

  // Verify idempotence on the formatted result before returning edits
  const secondDoc = parse(formattedText, cfg.maxFileSize ? { maxFileSize: cfg.maxFileSize } : {});
  const secondEdits = computeLineEdits(formattedText, secondDoc, cfg, range);
  if (secondEdits.length > 0 && !range) {
    return {
      status: "validation-failed",
      changed: false,
      text,
      edits: [],
      code: "MDL-FMT-NOT-IDEMPOTENT",
      reason: "Second formatting pass produced additional edits.",
      hasReadTimeEvaluation: doc.hasReadTimeEvaluation,
    };
  }

  return {
    status: "formatted",
    changed: true,
    text: formattedText,
    edits,
    hasReadTimeEvaluation: doc.hasReadTimeEvaluation,
  };
}

export function formatDocument(
  text: string,
  opts?: Partial<FormatterConfig>
): FormatResult {
  return runFormat(text, opts);
}

export function formatRange(
  text: string,
  startOffset: number,
  endOffset: number,
  opts?: Partial<FormatterConfig>
): FormatResult {
  const s = Math.max(0, Math.min(startOffset, text.length));
  const e = Math.max(s, Math.min(endOffset, text.length));
  return runFormat(text, opts, { startOffset: s, endOffset: e });
}
