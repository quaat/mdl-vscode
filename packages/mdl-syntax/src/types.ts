export type DiagnosticSeverity = "error" | "warning" | "info";
export type DiagnosticCertainty = "proven" | "likely" | "unknown";

export type DiagnosticCode =
  | "MDL-SYN-001" // Unterminated string literal
  | "MDL-SYN-002" // Unclosed container
  | "MDL-SYN-003" // Stray closing delimiter
  | "MDL-SYN-004" // Prefix or comment without an object
  | "MDL-SYN-005" // Mismatched closing delimiter
  | "MDL-SYN-006" // !> closing a non-segment FORM
  | "MDL-SYN-007" // !] closing [
  | "MDL-SYN-008" // Unterminated escape or CHARACTER literal
  | "MDL-LIM-001"; // File exceeds maxFileSize or token cap

export interface MdlDiagnostic {
  code: DiagnosticCode;
  message: string;
  start: number;
  end: number;
  severity: DiagnosticSeverity;
  certainty: DiagnosticCertainty;
}

export type OpenBracket = "<" | "(" | "[" | "{" | "![";
export type CloseBracket = ">" | ")" | "]" | "}" | "!]" | "!>";
export type PrefixKind = "'" | "," | "." | "!" | "%" | "%%" | ";";
export type NumberSubkind = "fix" | "fixDecimal" | "octal" | "float";

export interface BaseToken {
  start: number;
  end: number;
  text: string;
}

export interface WhitespaceToken extends BaseToken {
  kind: "whitespace";
}

export interface LangLineToken extends BaseToken {
  kind: "langLine";
}

export interface OpenToken extends BaseToken {
  kind: "open";
  bracket: OpenBracket;
}

export interface CloseToken extends BaseToken {
  kind: "close";
  bracket: CloseBracket;
}

export interface StringToken extends BaseToken {
  kind: "string";
  unterminated: boolean;
}

export interface CharacterToken extends BaseToken {
  kind: "character";
  unterminated: boolean;
  legacy: boolean;
}

export interface NumberToken extends BaseToken {
  kind: "number";
  subkind: NumberSubkind;
}

export interface AtomToken extends BaseToken {
  kind: "atom";
  escaped: boolean;
  unterminatedEscape: boolean;
  pname: string;
  trailers: string[];
  trailerStartOffset?: number;
}

export interface PrefixToken extends BaseToken {
  kind: "prefix";
  prefix: PrefixKind;
}

export interface HashTypeToken extends BaseToken {
  kind: "hashType";
  typeName: string;
  escaped: boolean;
}

export interface ErrorToken extends BaseToken {
  kind: "error";
}

export type Token =
  | WhitespaceToken
  | LangLineToken
  | OpenToken
  | CloseToken
  | StringToken
  | CharacterToken
  | NumberToken
  | AtomToken
  | PrefixToken
  | HashTypeToken
  | ErrorToken;

export interface LexOptions {
  maxFileSize?: number;
  maxTokens?: number;
}

export interface LexResult {
  tokens: Token[];
  tooLarge: boolean;
  diagnosticsTruncated: boolean;
  diagnostics: MdlDiagnostic[];
}

export type CstNodeKind =
  | "Document"
  | "Form"
  | "Segment"
  | "List"
  | "Vector"
  | "UVector"
  | "Template"
  | "Quote"
  | "LVal"
  | "GVal"
  | "ReadMacro"
  | "Typed"
  | "Comment"
  | "String"
  | "Character"
  | "Number"
  | "Atom"
  | "LangLine"
  | "Error";

export interface CstNode {
  kind: CstNodeKind;
  start: number;
  end: number;
  children: CstNode[];
  token?: Token;
  open?: OpenToken;
  close?: CloseToken;
  missingClose?: boolean;
  prefix?: PrefixToken | HashTypeToken;
  triviaTokens?: Token[];
  incomplete?: boolean;
}

export interface DocumentNode extends CstNode {
  kind: "Document";
  tokens: Token[];
  diagnostics: MdlDiagnostic[];
  tooLarge: boolean;
  diagnosticsTruncated: boolean;
  hasReadTimeEvaluation: boolean;
}

export interface ParseMetrics {
  tokensProcessed: number;
  stackScans: number;
  framesPopped: number;
  diagnosticsEmitted: number;
}

export interface ParseOptions extends LexOptions {
  metrics?: ParseMetrics;
}
