/**
 * Canonical MDL lexical specification.
 * Consumed by lexer.ts and scripts/build-grammar.mjs (ADR-0003).
 */

export const MDL_SPEC_REFS = {
  manualCommit: "89707367b951ea79bedc71f51ab213886e0f62ce",
  mdlRacketCommit: "f17e7b9a3458443a8cbfcb00e36e822cd0da6c41",
} as const;

/** Structural delimiter characters (manual §2.6.3.1, parser.rkt:56-60). */
export const DELIMITER_CHARS = [
  "<",
  ">",
  "(",
  ")",
  "[",
  "]",
  "{",
  "}",
  '"',
  ";",
  ",",
  "'",
] as const;

/** Character class inside [... ] for delimiters (whitespace, NUL, and structural delimiters). */
export const DELIMITER_CLASS_INNER = "\\s\\0<>()\\[\\]{}\";,'";

/** Atom-terminating digraphs (manual §7.2.3, §7.7.1; parser.rkt:72-77). */
export const ATOM_STOP_DIGRAPHS = ["!]", "!>"] as const;

/** Reader prefix characters. */
export const PREFIX_CHARS = ["'", ",", ".", "!", "%", ";"] as const;

/**
 * Number classification regexes matching mdl/compiler.rkt:102-115.
 * Note: Manual §2.6.1-2.6.2 restricts exponents to 2 digits and negative sign `-`
 * (tracked as OQ-02 in docs/CONFORMANCE.md).
 */
export const NUMBER_PATTERN_SOURCES = {
  fix: "^[+-]?[0-9]+$",
  fixDecimal: "^[+-]?[0-9]+\\.$",
  octal: "^\\*[0-7]+\\*$",
  floatDecimal: "^[+-]?[0-9]+\\.[0-9]+$",
  floatLeadingDot: "^\\.[0-9]+$",
  floatLeadingDotExp: "^\\.[0-9]+[Ee][+-]?[0-9]+$",
  floatExp: "^[+-]?[0-9]+(\\.[0-9]*)?[Ee][+-]?[0-9]+$",
  manualStrictExp: "^[+-]?([0-9]+(\\.[0-9]*)?|\\.[0-9]+)[Ee][+-]?[0-9]{1,2}$",
} as const;

export const NUMBER_REGEXES = {
  fix: new RegExp(NUMBER_PATTERN_SOURCES.fix),
  fixDecimal: new RegExp(NUMBER_PATTERN_SOURCES.fixDecimal),
  octal: new RegExp(NUMBER_PATTERN_SOURCES.octal),
  floatDecimal: new RegExp(NUMBER_PATTERN_SOURCES.floatDecimal),
  floatLeadingDot: new RegExp(NUMBER_PATTERN_SOURCES.floatLeadingDot),
  floatLeadingDotExp: new RegExp(NUMBER_PATTERN_SOURCES.floatLeadingDotExp),
  floatExp: new RegExp(NUMBER_PATTERN_SOURCES.floatExp),
} as const;

export function isMdlWhitespace(ch: string): boolean {
  if (ch === "\0") return true;
  const code = ch.charCodeAt(0);
  // ASCII whitespace: space, tab, LF, VT, FF, CR, plus Unicode whitespace
  if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) return true;
  if (code < 0x80) return false;
  return /\s/.test(ch);
}

export function isDelimiterChar(ch: string): boolean {
  if (isMdlWhitespace(ch)) return true;
  return (
    ch === "<" ||
    ch === ">" ||
    ch === "(" ||
    ch === ")" ||
    ch === "[" ||
    ch === "]" ||
    ch === "{" ||
    ch === "}" ||
    ch === '"' ||
    ch === ";" ||
    ch === "," ||
    ch === "'"
  );
}
