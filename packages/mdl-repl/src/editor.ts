/**
 * Editor helper: form extraction with offsets measured in Unicode code points
 * (Emacs buffer positions minus one), wrapping the shared UTF-16 based
 * `@mdl-tools/analysis` extractors.
 */
import { extractCurrentForm, extractPrecedingForm } from "@mdl-tools/analysis";

export type EditorFormResult =
  | { ok: true; start: number; end: number; source: string }
  | { ok: false; code: string; reason: string };

/** Convert a code point offset into a UTF-16 offset (clamped to the text). */
export function codePointToUtf16Offset(text: string, cpOffset: number): number {
  let utf16 = 0;
  let cp = 0;
  while (utf16 < text.length && cp < cpOffset) {
    const code = text.charCodeAt(utf16);
    utf16 += code >= 0xd800 && code <= 0xdbff && utf16 + 1 < text.length ? 2 : 1;
    cp++;
  }
  return utf16;
}

/** Count code points in text[0, utf16Offset). */
export function utf16ToCodePointOffset(text: string, utf16Offset: number): number {
  let cp = 0;
  let i = 0;
  while (i < utf16Offset && i < text.length) {
    const code = text.charCodeAt(i);
    i += code >= 0xd800 && code <= 0xdbff && i + 1 < text.length ? 2 : 1;
    cp++;
  }
  return cp;
}

export function extractFormForEditor(
  text: string,
  which: "current" | "preceding",
  cpOffset: number
): EditorFormResult {
  const offset = codePointToUtf16Offset(text, cpOffset);
  const res = which === "current" ? extractCurrentForm(text, offset) : extractPrecedingForm(text, offset);
  if (!res.ok) return { ok: false, code: res.code, reason: res.reason };
  return {
    ok: true,
    start: utf16ToCodePointOffset(text, res.startOffset),
    end: utf16ToCodePointOffset(text, res.endOffset),
    source: res.source,
  };
}
