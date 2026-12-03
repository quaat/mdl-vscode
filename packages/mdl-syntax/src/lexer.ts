import { isDelimiterChar, isMdlWhitespace, NUMBER_REGEXES } from "./spec";
import { LexOptions, LexResult, MdlDiagnostic, NumberSubkind, Token } from "./types";

export const DEFAULT_MAX_FILE_SIZE = 4_194_304;
export const DEFAULT_MAX_TOKENS = 2_000_000;

const LEADING_DOT_FLOAT_RE = /^[0-9]+([Ee][+-]?[0-9]+)?$/;

function classifyNumber(raw: string): NumberSubkind | undefined {
  if (NUMBER_REGEXES.fix.test(raw)) return "fix";
  if (NUMBER_REGEXES.fixDecimal.test(raw)) return "fixDecimal";
  if (NUMBER_REGEXES.octal.test(raw)) return "octal";
  if (
    NUMBER_REGEXES.floatDecimal.test(raw) ||
    NUMBER_REGEXES.floatLeadingDot.test(raw) ||
    NUMBER_REGEXES.floatLeadingDotExp.test(raw) ||
    NUMBER_REGEXES.floatExp.test(raw)
  ) {
    return "float";
  }
  return undefined;
}

function splitPnameAndTrailers(processed: string): { pname: string; trailers: string[] } {
  const idx = processed.indexOf("!-");
  if (idx <= 0) {
    return { pname: processed, trailers: [] };
  }
  const pname = processed.slice(0, idx);
  const trailers: string[] = [];
  let rest = processed.slice(idx + 2);
  while (true) {
    const nextIdx = rest.indexOf("!-");
    if (nextIdx === -1) {
      trailers.push(rest);
      break;
    }
    trailers.push(rest.slice(0, nextIdx));
    rest = rest.slice(nextIdx + 2);
  }
  return { pname, trailers };
}

function readAtomRun(
  text: string,
  startPos: number,
  diagnostics: MdlDiagnostic[]
): { endPos: number; processed: string; escaped: boolean; unterminatedEscape: boolean } {
  let pos = startPos;
  const len = text.length;
  let processed = "";
  let escaped = false;
  let unterminatedEscape = false;

  while (pos < len) {
    const ch = text[pos];
    if (isDelimiterChar(ch)) break;
    if (ch === "!" && pos + 1 < len && (text[pos + 1] === "]" || text[pos + 1] === ">")) {
      break;
    }
    if (ch === "\\") {
      escaped = true;
      pos += 1;
      if (pos >= len) {
        unterminatedEscape = true;
        diagnostics.push({
          code: "MDL-SYN-008",
          message: "Unterminated backslash escape in ATOM",
          start: pos - 1,
          end: pos,
          severity: "error",
          certainty: "proven",
        });
        break;
      }
      processed += text[pos];
      pos += 1;
    } else {
      processed += ch;
      pos += 1;
    }
  }

  return { endPos: pos, processed, escaped, unterminatedEscape };
}

export function lex(text: string, opts: LexOptions = {}): LexResult {
  const maxFileSize = opts.maxFileSize ?? DEFAULT_MAX_FILE_SIZE;
  const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
  const diagnostics: MdlDiagnostic[] = [];

  if (text.length > maxFileSize) {
    diagnostics.push({
      code: "MDL-LIM-001",
      message: `File size ${text.length} exceeds limit of ${maxFileSize} characters`,
      start: 0,
      end: 0,
      severity: "warning",
      certainty: "proven",
    });
    return { tokens: [], tooLarge: true, diagnostics };
  }

  const tokens: Token[] = [];
  const len = text.length;
  let pos = 0;

  if (len >= 9 && /^#lang[ \t]+mdl(?=$|[ \t\r\n])/.test(text)) {
    let end = 0;
    while (end < len && text[end] !== "\n" && text[end] !== "\r") {
      end += 1;
    }
    tokens.push({
      kind: "langLine",
      start: 0,
      end,
      text: text.slice(0, end),
    });
    pos = end;
  }

  while (pos < len) {
    if (tokens.length >= maxTokens) {
      diagnostics.push({
        code: "MDL-LIM-001",
        message: `Token count reached limit of ${maxTokens}`,
        start: pos,
        end: len,
        severity: "warning",
        certainty: "proven",
      });
      return { tokens, tooLarge: true, diagnostics };
    }

    const ch = text[pos];

    if (isMdlWhitespace(ch)) {
      const start = pos;
      pos += 1;
      while (pos < len && isMdlWhitespace(text[pos])) {
        pos += 1;
      }
      tokens.push({ kind: "whitespace", start, end: pos, text: text.slice(start, pos) });
      continue;
    }

    if (ch === "<" || ch === "(" || ch === "[" || ch === "{") {
      tokens.push({ kind: "open", bracket: ch, start: pos, end: pos + 1, text: ch });
      pos += 1;
      continue;
    }

    if (ch === ">" || ch === ")" || ch === "]" || ch === "}") {
      tokens.push({ kind: "close", bracket: ch, start: pos, end: pos + 1, text: ch });
      pos += 1;
      continue;
    }

    if (ch === ";" || ch === "'" || ch === ",") {
      tokens.push({ kind: "prefix", prefix: ch, start: pos, end: pos + 1, text: ch });
      pos += 1;
      continue;
    }

    if (ch === '"') {
      const start = pos;
      pos += 1;
      let closed = false;
      while (pos < len) {
        const c = text[pos];
        if (c === "\\") {
          pos += 1;
          if (pos >= len) {
            break;
          }
          pos += 1;
        } else if (c === '"') {
          pos += 1;
          closed = true;
          break;
        } else {
          pos += 1;
        }
      }
      const unterminated = !closed;
      if (unterminated) {
        diagnostics.push({
          code: "MDL-SYN-001",
          message: "Unterminated string literal",
          start,
          end: pos,
          severity: "error",
          certainty: "proven",
        });
      }
      tokens.push({
        kind: "string",
        start,
        end: pos,
        text: text.slice(start, pos),
        unterminated,
      });
      continue;
    }

    if (ch === ".") {
      const start = pos;
      // Check if this is a leading-dot FLOAT literal: .digits[Ee[+-]?digits] followed by delimiter/!]/!>/EOF
      let scan = pos + 1;
      while (scan < len && !isDelimiterChar(text[scan])) {
        if (
          text[scan] === "!" &&
          scan + 1 < len &&
          (text[scan + 1] === "]" || text[scan + 1] === ">")
        ) {
          break;
        }
        if (text[scan] === "\\") break;
        scan += 1;
      }
      const suffix = text.slice(pos + 1, scan);
      const stoppedAtCleanDelim =
        scan === len ||
        isDelimiterChar(text[scan]) ||
        (text[scan] === "!" && scan + 1 < len && (text[scan + 1] === "]" || text[scan + 1] === ">"));
      if (stoppedAtCleanDelim && suffix.length > 0 && LEADING_DOT_FLOAT_RE.test(suffix)) {
        pos = scan;
        tokens.push({
          kind: "number",
          subkind: "float",
          start,
          end: pos,
          text: text.slice(start, pos),
        });
      } else {
        pos += 1;
        tokens.push({ kind: "prefix", prefix: ".", start, end: pos, text: "." });
      }
      continue;
    }

    if (ch === "!") {
      const start = pos;
      const next = pos + 1 < len ? text[pos + 1] : "";
      if (next === "\\" || next === '"') {
        const legacy = next === '"';
        if (pos + 2 >= len) {
          pos = len;
          diagnostics.push({
            code: "MDL-SYN-008",
            message: "Unterminated CHARACTER literal",
            start,
            end: pos,
            severity: "error",
            certainty: "proven",
          });
          tokens.push({
            kind: "character",
            start,
            end: pos,
            text: text.slice(start, pos),
            unterminated: true,
            legacy,
          });
        } else {
          pos += 3;
          tokens.push({
            kind: "character",
            start,
            end: pos,
            text: text.slice(start, pos),
            unterminated: false,
            legacy,
          });
        }
        continue;
      }
      if (next === "[") {
        pos += 2;
        tokens.push({ kind: "open", bracket: "![", start, end: pos, text: "![" });
        continue;
      }
      if (next === "]" || next === ">") {
        const bracket = next === "]" ? "!]" : "!>";
        pos += 2;
        tokens.push({ kind: "close", bracket, start, end: pos, text: bracket });
        continue;
      }
      pos += 1;
      tokens.push({ kind: "prefix", prefix: "!", start, end: pos, text: "!" });
      continue;
    }

    if (ch === "%") {
      const start = pos;
      if (pos + 1 < len && text[pos + 1] === "%") {
        pos += 2;
        tokens.push({ kind: "prefix", prefix: "%%", start, end: pos, text: "%%" });
      } else {
        pos += 1;
        tokens.push({ kind: "prefix", prefix: "%", start, end: pos, text: "%" });
      }
      continue;
    }

    if (ch === "#") {
      const start = pos;
      const { endPos, processed, escaped, unterminatedEscape } = readAtomRun(
        text,
        pos + 1,
        diagnostics
      );
      pos = endPos;
      if (processed === "" && !escaped) {
        tokens.push({
          kind: "atom",
          start,
          end: pos,
          text: text.slice(start, pos),
          escaped: false,
          unterminatedEscape,
          pname: "#",
          trailers: [],
        });
      } else {
        tokens.push({
          kind: "hashType",
          start,
          end: pos,
          text: text.slice(start, pos),
          typeName: "#" + processed,
          escaped,
        });
      }
      continue;
    }

    // Default: atom or number
    const start = pos;
    const { endPos, processed, escaped, unterminatedEscape } = readAtomRun(text, pos, diagnostics);
    pos = endPos;
    const raw = text.slice(start, pos);

    if (!escaped && !unterminatedEscape) {
      const subkind = classifyNumber(raw);
      if (subkind) {
        tokens.push({
          kind: "number",
          subkind,
          start,
          end: pos,
          text: raw,
        });
        continue;
      }
    }

    const { pname, trailers } = splitPnameAndTrailers(processed);
    tokens.push({
      kind: "atom",
      start,
      end: pos,
      text: raw,
      escaped,
      unterminatedEscape,
      pname,
      trailers,
    });
  }

  return { tokens, tooLarge: false, diagnostics };
}
