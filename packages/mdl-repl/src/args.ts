import * as path from "node:path";

export type CliMode =
  | { kind: "repl" }
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "check" }
  | { kind: "form"; which: "current" | "preceding"; offset: number };

export interface CliOptions {
  mode: CliMode;
  rootDir: string;
  racketPath?: string;
  mdlRacketPath?: string;
  showTypes: boolean;
  prompt: boolean;
  banner: boolean;
}

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export const USAGE = `Usage: mdl-repl [options]

Interactive MDL listener backed by MDL-Racket (persistent session).

Options:
  --root DIR              Session root (default: current directory). Relative
                          :load paths and MDL FLOAD resolve against it.
  --racket PATH           Racket executable (default: 'racket' from PATH, or
                          $MDL_REPL_RACKET).
  --mdl-racket-path DIR   MDL-Racket checkout passed to Racket via -S (default:
                          the installed 'mdl' Racket package, or
                          $MDL_REPL_MDL_RACKET_PATH).
  --show-types            Print the MDL type next to each result value.
  --no-prompt             Do not print prompts (for scripted, piped use).
  --no-banner             Do not print the startup banner.
  --check                 Probe Racket/MDL-Racket listener support and exit.
  --form-at N             Editor helper: read an MDL document on stdin and
                          print (JSON) the top-level form containing character
                          offset N (0-based, Unicode code points).
  --form-before N         Editor helper: like --form-at, but the complete MDL
                          object ending before offset N.
  -h, --help              Show this help and exit.
  -v, --version           Show the version and exit.

REPL commands (only at the primary 'MDL> ' prompt, starting in column 0):
  :help                   Show command help.
  :load FILE              Load a historical (FLOAD-mode) MDL file into the session.
  :eval JSON              Evaluate exact source sent by an editor (see :help).
  :reset                  Replace the session with a new, clean one.
  :interrupt              Interrupt the running evaluation (also: Ctrl-C / SIGINT).
  :types [on|off]         Toggle printing of result types.
  :quit                   Shut down the listener and exit (also: EOF / Ctrl-D).
`;

function parseOffset(flag: string, value: string | undefined): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new CliUsageError(`${flag} requires a non-negative integer offset.`);
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new CliUsageError(`${flag} offset is out of range.`);
  }
  return n;
}

export function parseCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd()
): CliOptions {
  const opts: CliOptions = {
    mode: { kind: "repl" },
    rootDir: cwd,
    racketPath: env.MDL_REPL_RACKET?.trim() || undefined,
    mdlRacketPath: env.MDL_REPL_MDL_RACKET_PATH?.trim() || undefined,
    showTypes: false,
    prompt: true,
    banner: true,
  };

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const flag = eq > 0 ? raw.slice(0, eq) : raw;
    const inlineValue = eq > 0 ? raw.slice(eq + 1) : undefined;
    const takeValue = (): string => {
      if (inlineValue !== undefined) return inlineValue;
      const next = argv[i + 1];
      if (next === undefined) {
        throw new CliUsageError(`${flag} requires a value.`);
      }
      i++;
      return next;
    };

    switch (flag) {
      case "-h":
      case "--help":
        opts.mode = { kind: "help" };
        break;
      case "-v":
      case "--version":
        opts.mode = { kind: "version" };
        break;
      case "--check":
        opts.mode = { kind: "check" };
        break;
      case "--root":
        opts.rootDir = path.resolve(cwd, takeValue());
        break;
      case "--racket": {
        const v = takeValue().trim();
        // Bare command names are resolved via PATH by the runtime; paths are made absolute.
        opts.racketPath = v.includes("/") || v.includes("\\") ? path.resolve(cwd, v) : v;
        break;
      }
      case "--mdl-racket-path":
        opts.mdlRacketPath = path.resolve(cwd, takeValue());
        break;
      case "--show-types":
        opts.showTypes = true;
        break;
      case "--no-prompt":
        opts.prompt = false;
        break;
      case "--no-banner":
        opts.banner = false;
        break;
      case "--form-at":
        opts.mode = { kind: "form", which: "current", offset: parseOffset(flag, takeValue()) };
        break;
      case "--form-before":
        opts.mode = { kind: "form", which: "preceding", offset: parseOffset(flag, takeValue()) };
        break;
      default:
        throw new CliUsageError(`Unknown option '${raw}'. Run 'mdl-repl --help' for usage.`);
    }
  }
  if (opts.mdlRacketPath !== undefined && !path.isAbsolute(opts.mdlRacketPath)) {
    opts.mdlRacketPath = path.resolve(cwd, opts.mdlRacketPath);
  }
  return opts;
}
