import type { ListenerCapabilities, ListenerEvalResult } from "@mdl-tools/runtime";

export const PRIMARY_PROMPT = "MDL> ";
export const CONTINUATION_PROMPT = "...  ";

/** Prefix for REPL-generated notices; `;` keeps them readable as MDL comments. */
export const NOTE_PREFIX = "; ";
/** Prefix for diagnostics, distinct from program output and result values. */
export const ERROR_PREFIX = "** ";

export function formatBanner(rootDir: string, caps: ListenerCapabilities | undefined): string {
  const parts: string[] = [];
  if (caps?.packageVersion) parts.push(`mdl-racket ${caps.packageVersion}`);
  if (caps?.racketVersion) {
    parts.push(`Racket ${caps.racketVersion}${caps.racketVm ? ` [${caps.racketVm}]` : ""}`);
  }
  const runtime = parts.length > 0 ? parts.join(" on ") : "MDL-Racket";
  return (
    "MDL Interactive Listener\n" +
    `${NOTE_PREFIX}${runtime}; session root: ${rootDir}\n` +
    `${NOTE_PREFIX}Type :help for commands, :quit to exit.\n`
  );
}

export function formatLocation(err: NonNullable<ListenerEvalResult["error"]>): string | undefined {
  if (!err.file || typeof err.line !== "number") return undefined;
  return `${err.file}:${err.line}${typeof err.column === "number" ? `:${err.column}` : ""}`;
}

/**
 * Render an evaluation/load result as REPL text. Values are printed exactly as
 * MDL-Racket's PRIN1 produced them; nothing is re-interpreted here.
 */
export function formatEvalResult(
  res: ListenerEvalResult,
  opts: { showTypes: boolean; loadedPath?: string }
): string {
  let out = "";
  for (const entry of res.results) {
    let line = entry.value;
    if (opts.showTypes) line += `  ; ${entry.type}`;
    if (entry.truncated) line += "  ; [value truncated]";
    out += `${line}\n`;
  }
  if (res.status === "ok") {
    if (opts.loadedPath !== undefined) {
      const n =
        typeof res.completedExpressions === "number"
          ? ` (${res.completedExpressions} expression${res.completedExpressions === 1 ? "" : "s"})`
          : "";
      out += `${NOTE_PREFIX}loaded ${opts.loadedPath}${n}\n`;
    }
    return out;
  }
  if (res.status === "interrupted") {
    return `${out}${NOTE_PREFIX}interrupted\n`;
  }
  const err = res.error;
  const code = err?.code ?? (res.status === "unsupported" ? "UNSUPPORTED_MODE" : "ERROR");
  const stage = err?.stage ? ` (${err.stage})` : "";
  out += `${ERROR_PREFIX}${code}${stage}: ${err?.message ?? res.status}\n`;
  const loc = err ? formatLocation(err) : undefined;
  if (loc) out += `${ERROR_PREFIX}  at ${loc}\n`;
  if (code === "UNSUPPORTED_MODE") out += LANG_MODULE_HINT;
  return out;
}

export const LANG_MODULE_HINT =
  `${ERROR_PREFIX}  '#lang mdl' modules cannot be loaded into a persistent listener session.\n` +
  `${ERROR_PREFIX}  Run them standalone instead: racket FILE  (Emacs: M-x mdl-run-file)\n`;

export function formatError(code: string, message: string): string {
  return `${ERROR_PREFIX}${code}: ${message}\n`;
}

export const COMMAND_HELP = `REPL commands (recognized only at the primary 'MDL> ' prompt, in column 0):
  :help              Show this help.
  :load FILE         Load a historical (FLOAD-mode) MDL file into the session.
                     FILE is relative to the session root; quote names with
                     spaces as a JSON string, e.g. :load "my file.mud".
  :eval JSON         Evaluate exact source (machine interface for editors):
                     :eval "<+ 1 2>"   or
                     :eval {"source":"<+ 1 2>","sourceName":"/p/f.mud","startLine":3,"startColumn":1}
  :reset             Shut down this session and start a new, clean one.
  :interrupt         Interrupt the running evaluation (same as Ctrl-C / SIGINT).
  :types [on|off]    Toggle printing of result types.
  :quit              Shut down the listener and exit (same as EOF / Ctrl-D).

Input rules:
  - MDL forms may span lines; '...  ' prompts for the rest of an incomplete form.
    Ctrl-C (SIGINT) discards an incomplete form.
  - A line starting with ':' at the primary prompt is a REPL command. To evaluate
    MDL text beginning with ':', indent it with a space.
  - While an evaluation runs, typed lines are queued and delivered, one per
    request, to the MDL program when it asks for input (e.g. READSTRING).
    Lines it does not consume are evaluated afterwards as REPL input.
    Exactly ':interrupt' interrupts and exactly ':eof' sends end-of-file to the
    program instead.
`;
