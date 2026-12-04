import { isDelimiterChar, isMdlWhitespace, NUMBER_REGEXES } from "./spec";
import { LexOptions, LexResult, MdlDiagnostic, NumberSubkind, Token } from "./types";

export const DEFAULT_MAX_FILE_SIZE = 4_194_304;
export const DEFAULT_MAX_TOKENS = 2_000_000;
export const HARD_MAX_FILE_SIZE = 8_388_608;
export const HARD_MAX_TOKENS = 2_000_000;
export const HARD_MAX_DIAGNOSTICS = 2_000;

const LEADING_DOT_FLOAT_RE = /^[0-9]+([Ee][+-]?[0-9]+)?$/;

function isAsciiDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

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

function splitPnameAndTrailers(processed: string): {
  pname: string;
  trailers: string[];
  trailerProcessedIdx: number;
} {
  const idx = processed.indexOf("!-");
  if (idx < 0) {
    return { pname: processed, trailers: [], trailerProcessedIdx: -1 };
  }
  const pname = processed.slice(0, idx);
  const trailers: string[] = [];
  let cursor = idx + 2;
  while (true) {
    const nextIdx = processed.indexOf("!-", cursor);
    if (nextIdx === -1) {
      trailers.push(processed.slice(cursor));
      break;
    }
    trailers.push(processed.slice(cursor, nextIdx));
    cursor = nextIdx + 2;
  }
  return { pname, trailers, trailerProcessedIdx: idx };
}

function findSourceOffsetForProcessedIndex(
  text: string,
  startPos: number,
  endPos: number,
  targetProcessedIdx: number
): number {
  let pIdx = 0;
  let pos = startPos;
  while (pos < endPos && pIdx < targetProcessedIdx) {
    if (text[pos] === "\\" && pos + 1 < endPos) {
      pos += 2;
    } else {
      pos += 1;
    }
    pIdx += 1;
  }
  return pos;
}

function readAtomRun(
  text: string,
  startPos: number,
  emitDiagnostic: (d: MdlDiagnostic) => void
): { endPos: number; processed: string; escaped: boolean; unterminatedEscape: boolean } {
  let pos = startPos;
  const len = text.length;
  const parts: string[] = [];
  let chunkStart = pos;
  let escaped = false;
  let unterminatedEscape = false;

  while (pos < len) {
    const ch = text[pos];
    if (isDelimiterChar(ch)) break;
    if (ch === "!" && pos + 1 < len && (text[pos + 1] === "]" || text[pos + 1] === ">")) {
      break;
    }
    if (ch === "\\") {
      if (pos > chunkStart) {
        parts.push(text.slice(chunkStart, pos));
      }
      escaped = true;
      pos += 1;
      if (pos >= len) {
        unterminatedEscape = true;
        emitDiagnostic({
          code: "MDL-SYN-008",
          message: "Unterminated backslash escape in ATOM",
          start: pos - 1,
          end: pos,
          severity: "error",
          certainty: "proven",
        });
        chunkStart = pos;
        break;
      }
      parts.push(text[pos]);
      pos += 1;
      chunkStart = pos;
    } else {
      pos += 1;
    }
  }

  if (pos > chunkStart) {
    parts.push(text.slice(chunkStart, pos));
  }
  const processed = parts.length === 1 ? parts[0] : parts.join("");

  return { endPos: pos, processed, escaped, unterminatedEscape };
}

export function lex(text: string, opts: LexOptions = {}): LexResult {
  const maxFileSize = Math.min(opts.maxFileSize ?? DEFAULT_MAX_FILE_SIZE, HARD_MAX_FILE_SIZE);
  const maxTokens = Math.min(opts.maxTokens ?? DEFAULT_MAX_TOKENS, HARD_MAX_TOKENS);
  const diagnostics: MdlDiagnostic[] = [];
  let diagnosticsTruncated = false;

  const emitDiagnostic = (d: MdlDiagnostic): void => {
    if (diagnostics.length < HARD_MAX_DIAGNOSTICS) {
      diagnostics.push(d);
    } else if (!diagnosticsTruncated) {
      diagnosticsTruncated = true;
      diagnostics.push({
        code: "MDL-LIM-001",
        message: `Diagnostics truncated after ${HARD_MAX_DIAGNOSTICS} entries`,
        start: d.start,
        end: d.end,
        severity: "warning",
        certainty: "proven",
      });
    }
  };

  if (text.length > maxFileSize) {
    diagnostics.push({
      code: "MDL-LIM-001",
      message: `File size ${text.length} exceeds limit of ${maxFileSize} characters`,
      start: 0,
      end: 0,
      severity: "warning",
      certainty: "proven",
    });
    return { tokens: [], tooLarge: true, diagnosticsTruncated: false, diagnostics };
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
      emitDiagnostic({
        code: "MDL-LIM-001",
        message: `Token count reached limit of ${maxTokens}`,
        start: pos,
        end: len,
        severity: "warning",
        certainty: "proven",
      });
      return { tokens, tooLarge: true, diagnosticsTruncated, diagnostics };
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
        emitDiagnostic({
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
      // O(1) rejection unless immediately followed by an ASCII digit
      if (pos + 1 < len && isAsciiDigit(text[pos + 1])) {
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
          (text[scan] === "!" &&
            scan + 1 < len &&
            (text[scan + 1] === "]" || text[scan + 1] === ">"));
        if (stoppedAtCleanDelim && LEADING_DOT_FLOAT_RE.test(suffix)) {
          pos = scan;
          tokens.push({
            kind: "number",
            subkind: "float",
            start,
            end: pos,
            text: text.slice(start, pos),
          });
          continue;
        }
      }
      pos += 1;
      tokens.push({ kind: "prefix", prefix: ".", start, end: pos, text: "." });
      continue;
    }

    if (ch === "!" && text[pos + 1] !== "-") {
      const start = pos;
      const next = pos + 1 < len ? text[pos + 1] : "";
      if (next === "\\" || next === '"') {
        const legacy = next === '"';
        if (pos + 2 >= len) {
          pos = len;
          emitDiagnostic({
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
        emitDiagnostic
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
    const { endPos, processed, escaped, unterminatedEscape } = readAtomRun(
      text,
      pos,
      emitDiagnostic
    );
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

    const { pname, trailers, trailerProcessedIdx } = splitPnameAndTrailers(processed);
    const trailerStartOffset =
      trailerProcessedIdx < 0
        ? undefined
        : !escaped
        ? start + trailerProcessedIdx
        : findSourceOffsetForProcessedIndex(text, start, pos, trailerProcessedIdx);
    tokens.push({
      kind: "atom",
      start,
      end: pos,
      text: raw,
      escaped,
      unterminatedEscape,
      pname,
      trailers,
      trailerStartOffset,
    });
  }

  return { tokens, tooLarge: false, diagnosticsTruncated, diagnostics };
}
