import { RuntimeDiagnostic } from "./types";

const LOADER_DIAG_PREFIX = "__MDL_DIAG__:";
const READER_ERR_RE = /^mdl-reader:\s+(.+?):(\d+):(\d+):\s*(.+)$/;
const RUNTIME_ERR_RE = /^(mdl-[a-z0-9-]+):\s*(.+)$/i;
const BODY_OF_RE = /^\s*body of\s+"([^"]+)"/;

interface RawLoaderDiagnostic {
  classification?: unknown;
  stage?: unknown;
  file?: unknown;
  line?: unknown;
  column?: unknown;
  exception?: unknown;
  load_chain?: unknown;
}

function normalizeStage(s: unknown): RuntimeDiagnostic["stage"] {
  if (s === "reader" || s === "compiler" || s === "loader" || s === "runtime") {
    return s;
  }
  return "unknown";
}

/**
 * Parse MDL-Racket stderr into structured diagnostics.
 * Never fabricates line or column numbers when the runtime does not emit them.
 */
export function parseRuntimeDiagnostics(
  stderr: string,
  defaultFilePath?: string
): RuntimeDiagnostic[] {
  const lines = stderr.split(/\r?\n/);
  const diagnostics: RuntimeDiagnostic[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;

    if (line.startsWith(LOADER_DIAG_PREFIX)) {
      const jsonText = line.slice(LOADER_DIAG_PREFIX.length).trim();
      try {
        const parsed = JSON.parse(jsonText) as RawLoaderDiagnostic;
        const lineNum = typeof parsed.line === "number" && parsed.line >= 1 ? parsed.line : undefined;
        const colNum =
          typeof parsed.column === "number" && parsed.column >= 1 ? parsed.column : undefined;
        const fileStr = typeof parsed.file === "string" ? parsed.file : defaultFilePath;
        const loadChain = Array.isArray(parsed.load_chain)
          ? parsed.load_chain.filter((x): x is string => typeof x === "string")
          : undefined;
        diagnostics.push({
          filePath: fileStr,
          line: lineNum,
          column: colNum,
          hasPosition: lineNum !== undefined && colNum !== undefined,
          stage: normalizeStage(parsed.stage),
          message: typeof parsed.exception === "string" ? parsed.exception : jsonText,
          loadChain,
          raw: line,
        });
        continue;
      } catch {
        // Fall through to plain diagnostic if JSON is malformed
      }
    }

    const readerMatch = READER_ERR_RE.exec(line);
    if (readerMatch) {
      const filePath = readerMatch[1];
      const lineNum = Number(readerMatch[2]);
      const colNum = Number(readerMatch[3]);
      const msg = readerMatch[4];
      diagnostics.push({
        filePath,
        line: Number.isFinite(lineNum) && lineNum >= 1 ? lineNum : undefined,
        column: Number.isFinite(colNum) && colNum >= 1 ? colNum : undefined,
        hasPosition: Number.isFinite(lineNum) && lineNum >= 1 && Number.isFinite(colNum) && colNum >= 1,
        stage: "reader",
        message: msg,
        raw: line,
      });
      continue;
    }

    const rtMatch = RUNTIME_ERR_RE.exec(line);
    if (rtMatch) {
      let filePath = defaultFilePath;
      // Scan following context lines (up to 16) for `body of "<file>"`
      for (let j = i + 1; j < lines.length && j <= i + 16; j++) {
        const bodyMatch = BODY_OF_RE.exec(lines[j]);
        if (bodyMatch) {
          filePath = bodyMatch[1];
          break;
        }
      }
      diagnostics.push({
        filePath,
        hasPosition: false,
        stage: "runtime",
        message: `${rtMatch[1]}: ${rtMatch[2]}`,
        raw: line,
      });
    }
  }

  return diagnostics;
}
