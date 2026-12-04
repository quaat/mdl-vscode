import { execFileSync, spawn } from "node:child_process";
import * as path from "node:path";
import { parseRuntimeDiagnostics } from "./diagnostics";
import {
  ExecutionOutcome,
  ExecutionRequest,
  ExecutionStatus,
  ProcessAdapter,
  SpawnOptions,
  SpawnedProcessHandle,
} from "./types";

export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024; // 1 MiB

const FORBIDDEN_ENV_KEYS = new Set([
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "PLTCOLLECTS",
  "PLTADDONDIR",
  "PLTUSERHOME",
  "RACKET_EXE",
]);

/**
 * Racket `-e` driver for historical `.mud` / `.mdl` files using `mdl/loader`.
 * Receives `<rootDir>` and `<relEntry>` strictly via `current-command-line-arguments`
 * (never string-interpolated).
 */
const FLOAD_LOADER_DRIVER = `
(require racket/port json mdl/loader)
(define argv (current-command-line-arguments))
(define root-dir (string->path (vector-ref argv 0)))
(define entry-rel (vector-ref argv 1))
(define s (make-mdl-session root-dir #:input-port (current-input-port) #:output-port (current-output-port)))
(with-handlers ([exn:fail:mdl-load?
                 (lambda (e)
                   (eprintf "__MDL_DIAG__:~a\\n" (jsexpr->string (exn:fail:mdl-load-diagnostic e)))
                   (exit 1))])
  (define res (mdl-session-load! s entry-rel))
  (when (equal? (hash-ref res 'status "FAIL") "FAIL")
    (exit 1)))
`.trim();

export function buildSafeSpawnEnv(
  userEnv?: Record<string, string>,
  projectEnv?: Record<string, string>
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env };
  for (const layer of [projectEnv, userEnv]) {
    if (!layer) continue;
    for (const [k, v] of Object.entries(layer)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      if (FORBIDDEN_ENV_KEYS.has(k.toUpperCase())) continue;
      if (typeof v === "string") {
        merged[k] = v;
      }
    }
  }
  return merged;
}

export const defaultProcessAdapter: ProcessAdapter = {
  spawn(command: string, args: string[], options: SpawnOptions): SpawnedProcessHandle {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      detached: options.detached ?? process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    return {
      get pid() {
        return child.pid;
      },
      onStdout(listener) {
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", listener);
      },
      onStderr(listener) {
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", listener);
      },
      onExit(listener) {
        child.on("close", listener);
      },
      onError(listener) {
        child.on("error", listener);
      },
      writeStdin(data) {
        if (!child.stdin.destroyed) child.stdin.write(data);
      },
      endStdin() {
        if (!child.stdin.destroyed) child.stdin.end();
      },
      kill(signal) {
        return child.kill(signal);
      },
    };
  },
  killProcessTree(pid: number, signal: NodeJS.Signals = "SIGTERM"): void {
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        try {
          process.kill(pid, signal);
        } catch {
          // Process already exited
        }
      }
      return;
    }
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        process.kill(pid, signal);
      } catch {
        // Process already exited
      }
    }
  },
};

export interface RunningSession {
  readonly sessionId: string;
  readonly entryFile: string;
  writeStdin(data: string): void;
  endStdin(): void;
  cancel(): void;
  readonly done: Promise<ExecutionOutcome>;
}

export function buildExecutionCommand(req: ExecutionRequest): {
  command: string;
  args: string[];
} {
  const command = (req.runtime?.racketPath ?? "").trim() || "racket";
  const args: string[] = [];
  const mdlRacketPath = req.runtime?.mdlRacketPath?.trim();
  if (mdlRacketPath) {
    args.push("-S", mdlRacketPath);
  }
  if (req.mode === "fload-loader") {
    const absRoot = path.resolve(req.workingDirectory);
    const absEntry = path.resolve(req.entryFile);
    const relEntry = path.relative(absRoot, absEntry);
    args.push("-e", FLOAD_LOADER_DRIVER, "--", absRoot, relEntry);
  } else {
    args.push(req.entryFile);
  }
  if (req.args && req.args.length > 0) {
    args.push(...req.args);
  }
  return { command, args };
}

export class MdlRuntimeRunner {
  private readonly sessions = new Map<string, RunningSession>();
  private nextId = 1;

  constructor(private readonly adapter: ProcessAdapter = defaultProcessAdapter) {}

  getActiveSessionIds(): string[] {
    return [...this.sessions.keys()];
  }

  start(req: ExecutionRequest): RunningSession {
    const sessionId = `mdl-run-${this.nextId++}`;
    const startMs = Date.now();
    const maxOutputBytes = req.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const { command, args } = buildExecutionCommand(req);
    const env = buildSafeSpawnEnv(req.runtime?.env, req.env);

    const handle = this.adapter.spawn(command, args, {
      cwd: req.workingDirectory,
      env,
      detached: process.platform !== "win32",
    });

    let stdout = "";
    let stderr = "";
    let totalBytes = 0;
    let outputTruncated = false;
    let cancelled = false;
    let timedOut = false;
    let spawnErr: Error | undefined;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    const terminate = (): void => {
      if (handle.pid !== undefined) {
        this.adapter.killProcessTree(handle.pid, "SIGTERM");
        if (process.platform !== "win32") {
          forceKillTimer = setTimeout(() => {
            if (!settled && handle.pid !== undefined) {
              this.adapter.killProcessTree(handle.pid, "SIGKILL");
            }
          }, 1000);
        }
      } else {
        handle.kill("SIGTERM");
      }
    };

    const done = new Promise<ExecutionOutcome>((resolve) => {
      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      if (req.timeoutMs !== undefined && req.timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          if (settled) return;
          timedOut = true;
          terminate();
        }, req.timeoutMs);
      }

      const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) return;
        settled = true;
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        this.sessions.delete(sessionId);

        let status: ExecutionStatus;
        if (spawnErr) status = "infrastructure-failure";
        else if (cancelled) status = "cancelled";
        else if (timedOut) status = "timeout";
        else if (code === 0) status = "success";
        else status = "runtime-failure";

        const diagnostics = parseRuntimeDiagnostics(stderr, req.entryFile);
        resolve({
          sessionId,
          status,
          exitCode: code,
          signal,
          stdout,
          stderr,
          outputTruncated,
          diagnostics,
          durationMs: Date.now() - startMs,
          errorMessage: spawnErr?.message,
        });
      };

      handle.onStdout((chunk) => {
        req.onStdout?.(chunk);
        const bytes = Buffer.byteLength(chunk, "utf8");
        if (totalBytes + bytes <= maxOutputBytes) {
          stdout += chunk;
          totalBytes += bytes;
        } else {
          outputTruncated = true;
        }
      });

      handle.onStderr((chunk) => {
        req.onStderr?.(chunk);
        const bytes = Buffer.byteLength(chunk, "utf8");
        if (totalBytes + bytes <= maxOutputBytes) {
          stderr += chunk;
          totalBytes += bytes;
        } else {
          outputTruncated = true;
        }
      });

      handle.onError((err) => {
        spawnErr = err;
        finish(null, null);
      });

      handle.onExit((code, signal) => {
        finish(code, signal);
      });
    });

    const session: RunningSession = {
      sessionId,
      entryFile: req.entryFile,
      writeStdin: (data: string) => handle.writeStdin(data),
      endStdin: () => handle.endStdin(),
      cancel: () => {
        if (settled) return;
        cancelled = true;
        terminate();
      },
      done,
    };

    this.sessions.set(sessionId, session);
    return session;
  }

  cancel(sessionId: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    s.cancel();
    return true;
  }

  disposeAll(): void {
    for (const s of [...this.sessions.values()]) {
      s.cancel();
    }
  }
}
