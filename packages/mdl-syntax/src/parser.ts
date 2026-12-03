import { lex } from "./lexer";
import {
  CloseBracket,
  CloseToken,
  CstNode,
  CstNodeKind,
  DocumentNode,
  HashTypeToken,
  LexOptions,
  MdlDiagnostic,
  OpenBracket,
  OpenToken,
  PrefixToken,
  Token,
} from "./types";

type ContainerKind = "Form" | "List" | "Vector" | "UVector" | "Template";
type WrapperKind = "Quote" | "LVal" | "GVal" | "Segment" | "ReadMacro" | "Typed" | "Comment";

interface StackFrame {
  role: "document" | "container" | "wrapper";
  node: CstNode;
  expectedOpen?: OpenBracket;
}

function containerKindForOpen(bracket: OpenBracket): ContainerKind {
  switch (bracket) {
    case "<":
      return "Form";
    case "(":
      return "List";
    case "[":
      return "Vector";
    case "![":
      return "UVector";
    case "{":
      return "Template";
  }
}

function wrapperKindForPrefix(tok: PrefixToken | HashTypeToken): WrapperKind {
  if (tok.kind === "hashType") return "Typed";
  switch (tok.prefix) {
    case "'":
      return "Quote";
    case ".":
      return "LVal";
    case ",":
      return "GVal";
    case "!":
      return "Segment";
    case "%":
    case "%%":
      return "ReadMacro";
    case ";":
      return "Comment";
  }
}

function isMatchingClose(openBracket: OpenBracket, closeBracket: CloseBracket): boolean {
  switch (openBracket) {
    case "<":
      return closeBracket === ">" || closeBracket === "!>";
    case "(":
      return closeBracket === ")";
    case "[":
      return closeBracket === "]" || closeBracket === "!]";
    case "![":
      return closeBracket === "]" || closeBracket === "!]";
    case "{":
      return closeBracket === "}";
  }
}

function isStrictClose(openBracket: OpenBracket, closeBracket: CloseBracket): boolean {
  switch (openBracket) {
    case "<":
      return closeBracket === ">";
    case "(":
      return closeBracket === ")";
    case "[":
      return closeBracket === "]";
    case "![":
      return closeBracket === "]" || closeBracket === "!]";
    case "{":
      return closeBracket === "}";
  }
}

export function parse(text: string, opts: LexOptions = {}): DocumentNode {
  const lexRes = lex(text, opts);
  const diagnostics: MdlDiagnostic[] = [...lexRes.diagnostics];

  const doc: DocumentNode = {
    kind: "Document",
    start: 0,
    end: text.length,
    children: [],
    tokens: lexRes.tokens,
    diagnostics,
    tooLarge: lexRes.tooLarge,
    hasReadTimeEvaluation: false,
  };

  if (lexRes.tooLarge) {
    return doc;
  }

  const stack: StackFrame[] = [{ role: "document", node: doc }];

  const attachCompletedNode = (completed: CstNode): void => {
    while (stack.length > 1) {
      const top = stack[stack.length - 1];
      if (top.role === "wrapper") {
        top.node.children.push(completed);
        top.node.end = completed.end;
        if (completed.kind === "Comment") {
          // A comment inside another comment's trivia or a prefix's trivia
          // does not satisfy the outer wrapper's payload.
          return;
        }
        stack.pop();
        completed = top.node;
      } else {
        top.node.children.push(completed);
        top.node.end = Math.max(top.node.end, completed.end);
        return;
      }
    }
    doc.children.push(completed);
  };

  const flushIncompleteWrappers = (endPos: number): void => {
    while (stack.length > 1 && stack[stack.length - 1].role === "wrapper") {
      const frame = stack.pop()!;
      frame.node.incomplete = true;
      frame.node.end = endPos;
      diagnostics.push({
        code: "MDL-SYN-004",
        message: `${frame.node.kind} without an MDL object`,
        start: frame.node.start,
        end: endPos,
        severity: "error",
        certainty: "proven",
      });
      attachCompletedNode(frame.node);
    }
  };

  for (const tok of lexRes.tokens) {
    switch (tok.kind) {
      case "whitespace": {
        const top = stack[stack.length - 1];
        if (!top.node.triviaTokens) top.node.triviaTokens = [];
        top.node.triviaTokens.push(tok);
        break;
      }

      case "langLine": {
        attachCompletedNode({
          kind: "LangLine",
          start: tok.start,
          end: tok.end,
          children: [],
          token: tok,
        });
        break;
      }

      case "string": {
        attachCompletedNode({
          kind: "String",
          start: tok.start,
          end: tok.end,
          children: [],
          token: tok,
          incomplete: tok.unterminated,
        });
        break;
      }

      case "character": {
        attachCompletedNode({
          kind: "Character",
          start: tok.start,
          end: tok.end,
          children: [],
          token: tok,
          incomplete: tok.unterminated,
        });
        break;
      }

      case "number": {
        attachCompletedNode({
          kind: "Number",
          start: tok.start,
          end: tok.end,
          children: [],
          token: tok,
        });
        break;
      }

      case "atom": {
        attachCompletedNode({
          kind: "Atom",
          start: tok.start,
          end: tok.end,
          children: [],
          token: tok,
          incomplete: tok.unterminatedEscape,
        });
        break;
      }

      case "error": {
        attachCompletedNode({
          kind: "Error",
          start: tok.start,
          end: tok.end,
          children: [],
          token: tok,
        });
        break;
      }

      case "prefix":
      case "hashType": {
        const kind: CstNodeKind = wrapperKindForPrefix(tok);
        if (kind === "ReadMacro") {
          doc.hasReadTimeEvaluation = true;
        }
        const node: CstNode = {
          kind,
          start: tok.start,
          end: tok.end,
          children: [],
          prefix: tok,
        };
        stack.push({ role: "wrapper", node });
        break;
      }

      case "open": {
        const openTok: OpenToken = tok;
        const kind = containerKindForOpen(openTok.bracket);
        const node: CstNode = {
          kind,
          start: openTok.start,
          end: openTok.end,
          children: [],
          open: openTok,
          missingClose: false,
        };
        stack.push({ role: "container", node, expectedOpen: openTok.bracket });
        break;
      }

      case "close": {
        const closeTok: CloseToken = tok;
        flushIncompleteWrappers(closeTok.start);

        // Find nearest matching container on the stack
        let matchIdx = -1;
        for (let i = stack.length - 1; i >= 1; i--) {
          const frame = stack[i];
          if (
            frame.role === "container" &&
            frame.expectedOpen &&
            isMatchingClose(frame.expectedOpen, closeTok.bracket)
          ) {
            matchIdx = i;
            break;
          }
        }

        if (matchIdx === -1) {
          diagnostics.push({
            code: "MDL-SYN-003",
            message: `Unexpected closing delimiter '${closeTok.bracket}'`,
            start: closeTok.start,
            end: closeTok.end,
            severity: "error",
            certainty: "proven",
          });
          attachCompletedNode({
            kind: "Error",
            start: closeTok.start,
            end: closeTok.end,
            children: [],
            token: closeTok,
          });
          break;
        }

        // Close any inner unclosed containers as missingClose
        while (stack.length - 1 > matchIdx) {
          const unclosed = stack.pop()!;
          unclosed.node.missingClose = true;
          unclosed.node.incomplete = true;
          unclosed.node.end = closeTok.start;
          diagnostics.push({
            code: "MDL-SYN-002",
            message: `Unclosed '${unclosed.expectedOpen}'`,
            start: unclosed.node.start,
            end: unclosed.node.open ? unclosed.node.open.end : unclosed.node.end,
            severity: "error",
            certainty: "proven",
          });
          attachCompletedNode(unclosed.node);
        }

        // Now close the matched container
        const matched = stack.pop()!;
        matched.node.close = closeTok;
        matched.node.end = closeTok.end;

        // Check !> on non-segment FORM (MDL-SYN-006) and !] on [ (MDL-SYN-007)
        if (matched.expectedOpen === "<" && closeTok.bracket === "!>") {
          const parentTop = stack[stack.length - 1];
          const isSegmentPayload =
            parentTop.role === "wrapper" && parentTop.node.kind === "Segment";
          if (!isSegmentPayload) {
            diagnostics.push({
              code: "MDL-SYN-006",
              message: "'!>' used to close a non-segment FORM",
              start: closeTok.start,
              end: closeTok.end,
              severity: "warning",
              certainty: "proven",
            });
          }
        } else if (matched.expectedOpen === "[" && closeTok.bracket === "!]") {
          diagnostics.push({
            code: "MDL-SYN-007",
            message: "'!]' used to close a VECTOR '[' instead of '![ '",
            start: closeTok.start,
            end: closeTok.end,
            severity: "warning",
            certainty: "proven",
          });
        } else if (matched.expectedOpen && !isStrictClose(matched.expectedOpen, closeTok.bracket)) {
          diagnostics.push({
            code: "MDL-SYN-005",
            message: `Mismatched closing delimiter '${closeTok.bracket}' for '${matched.expectedOpen}'`,
            start: closeTok.start,
            end: closeTok.end,
            severity: "error",
            certainty: "proven",
          });
        }

        attachCompletedNode(matched.node);
        break;
      }
    }
  }

  // At EOF, flush incomplete wrappers and unclosed containers
  while (stack.length > 1) {
    const top = stack[stack.length - 1];
    if (top.role === "wrapper") {
      flushIncompleteWrappers(text.length);
    } else if (top.role === "container") {
      const unclosed = stack.pop()!;
      unclosed.node.missingClose = true;
      unclosed.node.incomplete = true;
      unclosed.node.end = text.length;
      diagnostics.push({
        code: "MDL-SYN-002",
        message: `Unclosed '${unclosed.expectedOpen}' at end of file`,
        start: unclosed.node.start,
        end: unclosed.node.open ? unclosed.node.open.end : unclosed.node.end,
        severity: "error",
        certainty: "proven",
      });
      attachCompletedNode(unclosed.node);
    } else {
      break;
    }
  }

  return doc;
}
