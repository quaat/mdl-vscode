import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { parseRuntimeDiagnostics } from "./diagnostics";
import {
  DisposeResult,
  ExecutionOutcome,
  ExecutionRequest,
  ExecutionStatus,
  ProcessAdapter,
  SpawnOptions,
  SpawnedProcessHandle,
} from "./types";

export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024; // 1 MiB

const FORBIDDEN_ENV_KEYS = new Set([
  "PATH",
  "PATHEXT",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "PLTCOLLECTS",
  "PLTADDONDIR",
  "PLTUSERHOME",
  "PLTCONFIGDIR",
  "PLTCOMPILEDROOTS",
  "PLT_EXTENSION_LIB_PATHS",
  "PLTPLANETDIR",
  "RACKET_EXE",
]);

export class ExecutableResolutionError extends Error {
  constructor(
    public readonly code: "RACKET_NOT_FOUND" | "INVALID_EXECUTABLE",
    message: string
  ) {
    super(message);
    this.name = "ExecutableResolutionError";
  }
}

/**
 * Racket `-e` driver for historical `.mud` / `.mdl` files using `mdl/loader`.
 * Receives `<rootDir>` and `<relEntry>` strictly via `current-command-line-arguments`
 * (never string-interpolated). Emits `__MDL_DIAG__` JSON on both raised
 * `exn:fail:mdl-load` and returned `status: "FAIL"` with `'failure`.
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
    (define fail (hash-ref res 'failure #f))
    (when fail
      (eprintf "__MDL_DIAG__:~a\\n" (jsexpr->string fail)))
    (exit 1)))
`.trim();

const WIN32_DIRECT_EXTS = new Set([".exe", ".com"]);

function getWin32DirectExtensions(env: NodeJS.ProcessEnv): string[] {
  const rawExts = (env.PATHEXT ?? ".EXE;.COM")
    .split(";")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => WIN32_DIRECT_EXTS.has(e));
  return rawExts.length > 0 ? rawExts : [".exe", ".com"];
}

function normalizeResolvedExecutable(candidate: string): string {
  try {
    return fs.realpathSync.native(candidate);
  } catch {
    return path.resolve(candidate);
  }
}

function isExecutableFile(candidate: string, env: NodeJS.ProcessEnv): boolean {
  let st: fs.Stats;
  try {
    st = fs.statSync(candidate);
  } catch {
    return false;
  }
  if (!st.isFile()) return false;
  if (process.platform === "win32") {
    const exts = getWin32DirectExtensions(env);
    const lower = candidate.toLowerCase();
    return exts.some((ext) => lower.endsWith(ext));
  }
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a configured Racket executable to an absolute, verified executable path.
 * Never returns an unresolved bare command name or relative path, and skips
 * relative / `.` PATH entries so workspace CWD cannot hijack lookup.
 */
export function resolveTrustedExecutable(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const raw = (configured ?? "").trim() || "racket";
  if (raw.includes("\0")) {
    throw new ExecutableResolutionError("INVALID_EXECUTABLE", "Executable path contains NUL byte.");
  }
  if (raw.includes("/") || raw.includes("\\")) {
    if (!path.isAbsolute(raw)) {
      throw new ExecutableResolutionError(
        "INVALID_EXECUTABLE",
        `Configured executable path must be absolute: '${raw}'`
      );
    }
    if (!fs.existsSync(raw)) {
      throw new ExecutableResolutionError(
        "RACKET_NOT_FOUND",
        `Racket executable not found at '${raw}'.`
      );
    }
    if (!isExecutableFile(raw, env)) {
      throw new ExecutableResolutionError(
        "INVALID_EXECUTABLE",
        `Configured path '${raw}' is not an executable regular file.`
      );
    }
    return normalizeResolvedExecutable(raw);
  }

  const pathEnv = env.PATH ?? env.Path ?? "";
  const exts =
    process.platform === "win32"
      ? getWin32DirectExtensions(env)
      : [""];

  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const ext of exts) {
      const candidate =
        process.platform === "win32" && !raw.toLowerCase().endsWith(ext.toLowerCase())
          ? path.join(dir, raw + ext)
          : path.join(dir, raw);
      if (isExecutableFile(candidate, env)) {
        return normalizeResolvedExecutable(candidate);
      }
    }
  }

  throw new ExecutableResolutionError(
    "RACKET_NOT_FOUND",
    `Racket executable '${raw}' not found in absolute PATH directories. Install Racket or configure mdl.runtime.racketPath.`
  );
}

export function buildSafeSpawnEnv(
  userEnv?: Record<string, string>,
  projectEnv?: Record<string, string>
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env };
  const findExistingKey = (key: string): string => {
    if (process.platform !== "win32") return key;
    const upper = key.toUpperCase();
    for (const existing of Object.keys(merged)) {
      if (existing.toUpperCase() === upper) return existing;
    }
    return key;
  };
  for (const layer of [projectEnv, userEnv]) {
    if (!layer) continue;
    for (const [k, v] of Object.entries(layer)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      if (k.length === 0 || k.includes("=") || k.includes("\0")) continue;
      if (FORBIDDEN_ENV_KEYS.has(k.toUpperCase())) continue;
      if (typeof v === "string" && !v.includes("\0")) {
        merged[findExistingKey(k)] = v;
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
      windowsHide: true,
    });
    child.stdin.on("error", () => {
      // Ignore EPIPE when child closes stdin early
    });
    return {
      get pid() {
        return child.pid;
      },
      onStdout(listener) {
        child.stdout.on("data", (chunk: Buffer | string) => {
          listener(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
        });
      },
      onStderr(listener) {
        child.stderr.on("data", (chunk: Buffer | string) => {
          listener(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
        });
      },
      onExit(listener) {
        child.on("close", listener);
      },
      onError(listener) {
        child.on("error", listener);
      },
      writeStdin(data) {
        if (!child.stdin.destroyed && child.stdin.writable) {
          child.stdin.write(data);
        }
      },
      endStdin() {
        if (!child.stdin.destroyed) child.stdin.end();
      },
      kill(signal) {
        return child.kill(signal);
      },
    };
  },
  killProcessTree(pid: number, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
    if (process.platform === "win32") {
      const taskkillExe = path.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32",
        "taskkill.exe"
      );
      return new Promise((resolve, reject) => {
        let done = false;
        const finishOk = (): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const finishErr = (err: unknown): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        };
        const fallbackKill = (reason: string): void => {
          try {
            process.kill(pid, signal);
            finishOk();
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === "ESRCH") {
              finishOk();
            } else {
              finishErr(new Error(`${reason}: ${err instanceof Error ? err.message : String(err)}`));
            }
          }
        };
        const killer = spawn(taskkillExe, ["/PID", String(pid), "/T", "/F"], {
          shell: false,
          stdio: "ignore",
          windowsHide: true,
        });
        const timer = setTimeout(() => {
          try {
            killer.kill("SIGKILL");
          } catch {
            // Ignore
          }
          fallbackKill("taskkill timed out after 4000ms");
        }, 4000);
        killer.on("close", (code) => {
          if (code !== 0) {
            fallbackKill(`taskkill exited with code ${code ?? "null"}`);
          } else {
            finishOk();
          }
        });
        killer.on("error", (err) => {
          fallbackKill(`taskkill error (${err.message})`);
        });
      });
    }
    try {
      process.kill(-pid, signal);
    } catch (groupErr) {
      const groupCode = (groupErr as NodeJS.ErrnoException).code;
      try {
        process.kill(pid, signal);
      } catch (pidErr) {
        const pidCode = (pidErr as NodeJS.ErrnoException).code;
        if (pidCode !== "ESRCH" && groupCode !== "ESRCH") {
          return Promise.reject(pidErr instanceof Error ? pidErr : new Error(String(pidErr)));
        }
      }
    }
    return Promise.resolve();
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

export function buildExecutionCommand(
  req: ExecutionRequest,
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
): {
  command: string;
  args: string[];
} {
  const command = resolveExecutable(req.runtime?.racketPath);
  const args: string[] = [];
  const mdlRacketPath = req.runtime?.mdlRacketPath?.trim();
  if (mdlRacketPath) {
    if (mdlRacketPath.includes("\0") || !path.isAbsolute(mdlRacketPath)) {
      throw new ExecutableResolutionError(
        "INVALID_EXECUTABLE",
        `Configured mdlRacketPath must be an absolute path: '${mdlRacketPath}'`
      );
    }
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
    for (const a of req.args) {
      if (a.includes("\0")) {
        throw new Error("Execution argument contains NUL byte.");
      }
    }
    args.push(...req.args);
  }
  return { command, args };
}

/**
 * Truncate a UTF-8 Buffer to at most `maxBytes` without splitting a multibyte
 * UTF-8 sequence (walks back over any trailing continuation bytes `10xxxxxx` and
 * verifies the leading byte).
 */
export function sliceUtf8Safe(buf: Buffer, maxBytes: number): Buffer {
  if (maxBytes <= 0) return Buffer.alloc(0);
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end);
}

export class MdlRuntimeRunner {
  private readonly sessions = new Map<string, RunningSession>();
  private readonly pendingTerminations = new Set<Promise<void>>();
  private readonly terminationErrors: string[] = [];
  private nextId = 1;

  constructor(
    private readonly adapter: ProcessAdapter = defaultProcessAdapter,
    private readonly resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
  ) {}

  private trackTermination(p: Promise<void>): void {
    const tracked = p
      .catch((err: unknown) => {
        this.terminationErrors.push(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        this.pendingTerminations.delete(tracked);
      });
    this.pendingTerminations.add(tracked);
  }

  getActiveSessionIds(): string[] {
    return [...this.sessions.keys()];
  }

  start(req: ExecutionRequest): RunningSession {
    const sessionId = `mdl-run-${this.nextId++}`;
    const startMs = Date.now();
    const maxOutputBytes = req.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const { command, args } = buildExecutionCommand(req, this.resolveExecutable);
    const env = buildSafeSpawnEnv(req.runtime?.env, req.env);

    const handle = this.adapter.spawn(command, args, {
      cwd: req.workingDirectory,
      env,
      detached: process.platform !== "win32",
    });

    const stdoutParts: string[] = [];
    const stderrParts: string[] = [];
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let totalBytes = 0;
    let outputTruncated = false;
    let cancelled = false;
    let timedOut = false;
    let terminating = false;
    let spawnErr: Error | undefined;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    const terminate = (): void => {
      if (terminating || settled) return;
      terminating = true;
      if (handle.pid !== undefined) {
        const pid = handle.pid;
        this.trackTermination(this.adapter.killProcessTree(pid, "SIGTERM"));
        if (process.platform !== "win32") {
          forceKillTimer = setTimeout(() => {
            this.trackTermination(this.adapter.killProcessTree(pid, "SIGKILL"));
          }, 1000);
          forceKillTimer.unref?.();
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
        if (forceKillTimer) {
          let groupAlive = false;
          if (terminating && process.platform !== "win32" && handle.pid !== undefined) {
            try {
              process.kill(-handle.pid, 0);
              groupAlive = true;
            } catch {
              groupAlive = false;
            }
          }
          if (!groupAlive) {
            clearTimeout(forceKillTimer);
            forceKillTimer = undefined;
          }
        }
        this.sessions.delete(sessionId);

        const stdoutTail = stdoutDecoder.end();
        const stderrTail = stderrDecoder.end();
        if (!outputTruncated) {
          if (stdoutTail && totalBytes + Buffer.byteLength(stdoutTail, "utf8") <= maxOutputBytes) {
            stdoutParts.push(stdoutTail);
            totalBytes += Buffer.byteLength(stdoutTail, "utf8");
          }
          if (stderrTail && totalBytes + Buffer.byteLength(stderrTail, "utf8") <= maxOutputBytes) {
            stderrParts.push(stderrTail);
            totalBytes += Buffer.byteLength(stderrTail, "utf8");
          }
        }
        const stdout = stdoutParts.join("");
        const stderr = stderrParts.join("");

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

      const appendStreamChunk = (
        buf: Buffer,
        decoder: StringDecoder,
        parts: string[],
        onText: ((text: string) => void) | undefined,
        truncNotice: string
      ): void => {
        if (outputTruncated) return;
        const text = decoder.write(buf);
        const textBytes = Buffer.byteLength(text, "utf8");
        const remaining = maxOutputBytes - totalBytes;
        if (textBytes <= remaining) {
          if (text) {
            parts.push(text);
            totalBytes += textBytes;
            onText?.(text);
          }
          return;
        }
        const partial = sliceUtf8Safe(Buffer.from(text, "utf8"), remaining).toString("utf8");
        if (partial) {
          parts.push(partial);
          totalBytes += Buffer.byteLength(partial, "utf8");
          onText?.(partial);
        }
        outputTruncated = true;
        onText?.(truncNotice);
      };

      handle.onStdout((buf) => {
        appendStreamChunk(
          buf,
          stdoutDecoder,
          stdoutParts,
          req.onStdout,
          "\n[mdl-runtime] Output truncated at limit.\n"
        );
      });

      handle.onStderr((buf) => {
        appendStreamChunk(
          buf,
          stderrDecoder,
          stderrParts,
          req.onStderr,
          "\n[mdl-runtime] Error output truncated at limit.\n"
        );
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

  async disposeAll(graceTimeoutMs = 5000): Promise<DisposeResult> {
    const active = [...this.sessions.values()];
    for (const s of active) {
      s.cancel();
    }
    const waiters: Array<Promise<unknown>> = [
      ...active.map((s) => s.done),
      ...this.pendingTerminations,
    ];
    if (waiters.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled(waiters).then(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, graceTimeoutMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    const remainingSessionIds = this.getActiveSessionIds();
    const errors = this.terminationErrors.splice(0, this.terminationErrors.length);
    return {
      disposedCount: Math.max(0, active.length - remainingSessionIds.length),
      remainingSessionIds,
      terminationErrors: errors,
    };
  }
}
