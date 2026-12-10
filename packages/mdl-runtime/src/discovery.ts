import * as fs from "node:fs";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { ListenerCapabilities } from "./protocol";
import type { MonotonicSuiteDeadline } from "./nativeTestProtocol";
import { ProcessAdapter, ProbeResult, ResolvedMdlModules, RuntimeConfig, RuntimeVmKind } from "./types";
import { ExecutableResolutionError, buildSafeSpawnEnv, defaultProcessAdapter, resolveTrustedExecutable, sliceUtf8Safe } from "./runner";

export const DEFAULT_PROBE_TIMEOUT_MS = 30_000;
export const MAX_PROBE_OUTPUT_BYTES = 64 * 1024;

export function parseRacketVersion(output: string): { version: string; vmKind: RuntimeVmKind } {
  const verMatch = /Welcome to Racket\s+v([^\s\[]+)/i.exec(output);
  const version = verMatch ? verMatch[1] : output.trim() || "unknown";
  let vmKind: RuntimeVmKind = "unknown";
  if (/\[cs\]/i.test(output)) vmKind = "cs";
  else if (/\[bc\]/i.test(output)) vmKind = "bc";
  return { version, vmKind };
}

function runBoundedProbeCommand(
  adapter: ProcessAdapter,
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{
  timedOut: boolean;
  cancelled?: boolean;
  spawnError?: NodeJS.ErrnoException;
  exitCode: number | null;
  stdout: string;
  stderr: string;
}> {
  if (signal?.aborted) {
    return Promise.resolve({ timedOut: false, cancelled: true, exitCode: null, stdout: "", stderr: "" });
  }
  return new Promise((resolve) => {
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let stdout = "";
    let stderr = "";
    let settled = false;
    const handle = adapter.spawn(command, args, {
      cwd: process.cwd(),
      env,
      detached: process.platform !== "win32",
    });

    const killChild = (): void => {
      if (handle.pid !== undefined) {
        void adapter.killProcessTree(handle.pid, "SIGKILL");
      } else {
        handle.kill("SIGKILL");
      }
    };

    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killChild();
      stdout += stdoutDecoder.end();
      stderr += stderrDecoder.end();
      resolve({ timedOut: false, cancelled: true, exitCode: null, stdout, stderr });
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      killChild();
      stdout += stdoutDecoder.end();
      stderr += stderrDecoder.end();
      resolve({ timedOut: true, exitCode: null, stdout, stderr });
    }, timeoutMs);

    let stdoutBytes = 0;
    let stderrBytes = 0;
    const appendBounded = (buf: Buffer, decoder: StringDecoder, curBytes: number): { text: string; bytes: number } => {
      if (curBytes >= MAX_PROBE_OUTPUT_BYTES) return { text: "", bytes: curBytes };
      const text = decoder.write(buf);
      const bytes = Buffer.byteLength(text, "utf8");
      const remaining = MAX_PROBE_OUTPUT_BYTES - curBytes;
      if (bytes <= remaining) {
        return { text, bytes: curBytes + bytes };
      }
      const partial = sliceUtf8Safe(Buffer.from(text, "utf8"), remaining).toString("utf8");
      return { text: partial, bytes: curBytes + Buffer.byteLength(partial, "utf8") };
    };

    handle.onStdout((buf) => {
      const next = appendBounded(buf, stdoutDecoder, stdoutBytes);
      stdout += next.text;
      stdoutBytes = next.bytes;
    });
    handle.onStderr((buf) => {
      const next = appendBounded(buf, stderrDecoder, stderrBytes);
      stderr += next.text;
      stderrBytes = next.bytes;
    });
    handle.onError((err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      stdout += stdoutDecoder.end();
      stderr += stderrDecoder.end();
      resolve({
        timedOut: false,
        spawnError: err as NodeJS.ErrnoException,
        exitCode: null,
        stdout,
        stderr,
      });
    });
    handle.onExit((code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      stdout += stdoutDecoder.end();
      stderr += stderrDecoder.end();
      resolve({ timedOut: false, exitCode: code, stdout, stderr });
    });
  });
}

/**
 * Bounded, non-project-dependent capability probe for Racket + MDL-Racket.
 * Must only be invoked after explicit user action & trust verification.
 */
export async function probeRuntime(
  config: RuntimeConfig = {},
  adapter: ProcessAdapter = defaultProcessAdapter,
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable,
  signal?: AbortSignal,
  deadline?: MonotonicSuiteDeadline
): Promise<ProbeResult> {
  if (signal?.aborted) {
    return {
      ok: false,
      errorCode: "PROBE_CANCELLED",
      message: "Runtime probe cancelled.",
    };
  }
  if (deadline?.expired()) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: "Suite-wide deadline exceeded before runtime probe.",
    };
  }
  let racketPath: string;
  try {
    racketPath = resolveExecutable(config.racketPath);
  } catch (err) {
    if (err instanceof ExecutableResolutionError) {
      return {
        ok: false,
        errorCode: err.code,
        message: err.message,
      };
    }
    return {
      ok: false,
      errorCode: "INVALID_EXECUTABLE",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  const mdlRacketPath = config.mdlRacketPath?.trim() || undefined;
  if (mdlRacketPath && (mdlRacketPath.includes("\0") || !path.isAbsolute(mdlRacketPath))) {
    return {
      ok: false,
      errorCode: "INVALID_EXECUTABLE",
      message: `Configured mdl.runtime.mdlRacketPath must be an absolute path: '${mdlRacketPath}'`,
    };
  }
  const baseTimeoutMs = config.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const effectiveTimeout = (): number =>
    deadline ? Math.min(baseTimeoutMs, Math.max(1, Math.ceil(deadline.remainingMs()))) : baseTimeoutMs;
  const env = buildSafeSpawnEnv(config.env);

  if (deadline?.expired()) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: "Suite-wide deadline exceeded before Racket version probe.",
    };
  }
  const verTimeoutMs = effectiveTimeout();
  const verRes = await runBoundedProbeCommand(adapter, racketPath, ["--version"], env, verTimeoutMs, signal);
  if (verRes.cancelled) {
    return {
      ok: false,
      errorCode: "PROBE_CANCELLED",
      message: "Runtime probe cancelled.",
      stderr: verRes.stderr,
    };
  }
  if (verRes.timedOut) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: `Racket version probe timed out after ${verTimeoutMs}ms.`,
      stderr: verRes.stderr,
    };
  }
  if (verRes.spawnError) {
    const code = verRes.spawnError.code;
    if (code === "ENOENT") {
      return {
        ok: false,
        errorCode: "RACKET_NOT_FOUND",
        message: `Racket executable not found: '${racketPath}'. Install Racket or configure mdl.runtime.racketPath.`,
      };
    }
    return {
      ok: false,
      errorCode: "INVALID_EXECUTABLE",
      message: `Failed to execute '${racketPath}': ${verRes.spawnError.message}`,
    };
  }
  if (verRes.exitCode !== 0) {
    return {
      ok: false,
      errorCode: "INVALID_EXECUTABLE",
      message: `'${racketPath} --version' exited with code ${verRes.exitCode}.`,
      stderr: verRes.stderr,
    };
  }

  const { version, vmKind } = parseRacketVersion(verRes.stdout);
  const probeArgs: string[] = [];
  if (mdlRacketPath) {
    probeArgs.push("-S", mdlRacketPath);
  }
  probeArgs.push(
    "-e",
    "(require (only-in mdl/lang/main) mdl/loader) (displayln 'mdl-ok)"
  );

  if (deadline?.expired()) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: "Suite-wide deadline exceeded during runtime probe.",
    };
  }
  const mdlTimeoutMs = effectiveTimeout();
  const mdlRes = await runBoundedProbeCommand(adapter, racketPath, probeArgs, env, mdlTimeoutMs, signal);
  if (mdlRes.cancelled) {
    return {
      ok: false,
      errorCode: "PROBE_CANCELLED",
      message: "Runtime probe cancelled.",
      stderr: mdlRes.stderr,
    };
  }
  if (mdlRes.timedOut) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: `MDL-Racket capability probe timed out after ${mdlTimeoutMs}ms.`,
      stderr: mdlRes.stderr,
    };
  }
  if (mdlRes.spawnError || mdlRes.exitCode !== 0 || !mdlRes.stdout.includes("mdl-ok")) {
    return {
      ok: false,
      errorCode: "MDL_PACKAGE_MISSING",
      message: mdlRacketPath
        ? `MDL-Racket modules (mdl/lang/main, mdl/loader) could not be loaded from '${mdlRacketPath}'.`
        : "MDL-Racket package is not installed in this Racket environment. Configure mdl.runtime.mdlRacketPath or install the mdl package.",
      stderr: mdlRes.stderr,
    };
  }

  let listenerSupported = false;
  let debugSupported = false;
  let testSupported = false;
  let listenerCapabilities: ListenerCapabilities | undefined;
  let packageVersion: string | undefined;
  let listenerProtocolVersions: string[] | undefined;
  let debugProtocolVersions: string[] | undefined;
  let testProtocolVersions: string[] | undefined;

  const capArgs: string[] = [];
  if (mdlRacketPath) {
    capArgs.push("-S", mdlRacketPath);
  }
  capArgs.push("-l", "mdl/capabilities");
  if (deadline?.expired()) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: "Suite-wide deadline exceeded before capability probe.",
    };
  }
  const capRes = await runBoundedProbeCommand(adapter, racketPath, capArgs, env, effectiveTimeout(), signal);
  if (capRes.cancelled) {
    return {
      ok: false,
      errorCode: "PROBE_CANCELLED",
      message: "Runtime probe cancelled.",
      stderr: capRes.stderr,
    };
  }
  if (capRes.timedOut || deadline?.expired()) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: "Suite-wide deadline exceeded during capability probe.",
      stderr: capRes.stderr,
    };
  }
  if (!capRes.timedOut && !capRes.spawnError && capRes.exitCode === 0) {
    try {
      const parsed = JSON.parse(capRes.stdout.trim()) as Partial<ListenerCapabilities> & {
        debugSupported?: unknown;
        debugProtocolVersions?: unknown;
        testSupported?: unknown;
        testProtocolVersions?: unknown;
      };
      if (typeof parsed?.packageVersion === "string" && parsed.packageVersion.trim().length > 0) {
        packageVersion = parsed.packageVersion.trim();
      }
      if (parsed && parsed.persistentSession === true && Array.isArray(parsed.protocolVersions)) {
        listenerSupported = true;
        listenerCapabilities = parsed as ListenerCapabilities;
        listenerProtocolVersions = parsed.protocolVersions.filter(
          (v): v is string => typeof v === "string"
        );
      }
      if (parsed && parsed.debugSupported === true) {
        debugSupported = true;
      }
      if (Array.isArray(parsed?.debugProtocolVersions)) {
        debugProtocolVersions = parsed.debugProtocolVersions.filter(
          (v): v is string => typeof v === "string"
        );
      }
      if (parsed && parsed.testSupported === true) {
        testSupported = true;
      }
      if (Array.isArray(parsed?.testProtocolVersions)) {
        testProtocolVersions = parsed.testProtocolVersions.filter(
          (v): v is string => typeof v === "string"
        );
      }
    } catch {
      // Older or non-conforming mdl-racket installation; keep listenerSupported = false
    }
  }

  let resolvedModules: ResolvedMdlModules | undefined;
  let resolvedCollectionDir: string | undefined;
  const colArgs: string[] = [];
  if (mdlRacketPath) {
    colArgs.push("-S", mdlRacketPath);
  }
  colArgs.push(
    "-e",
    '(require json) (define (res f) (let ([p (collection-file-path f "mdl" #:fail (lambda (_) #f))]) (and p (path->string (simplify-path p))))) (displayln (jsexpr->string (hasheq \'langMain (res "lang/main.rkt") \'loader (res "loader.rkt") \'capabilities (res "capabilities.rkt") \'listener (res "listener.rkt") \'debugProtocol (res "debug-protocol.rkt") \'testProtocol (res "test-protocol.rkt"))))'
  );
  if (deadline?.expired()) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: "Suite-wide deadline exceeded before collection path probe.",
    };
  }
  const colRes = await runBoundedProbeCommand(adapter, racketPath, colArgs, env, effectiveTimeout(), signal);
  if (colRes.cancelled) {
    return {
      ok: false,
      errorCode: "PROBE_CANCELLED",
      message: "Runtime probe cancelled.",
      stderr: colRes.stderr,
    };
  }
  if (colRes.timedOut || deadline?.expired()) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: "Suite-wide deadline exceeded during collection path probe.",
      stderr: colRes.stderr,
    };
  }
  if (!colRes.timedOut && !colRes.spawnError && colRes.exitCode === 0) {
    try {
      const raw = JSON.parse(colRes.stdout.trim()) as Record<string, unknown>;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        resolvedModules = {
          ...(typeof raw.langMain === "string" ? { langMain: raw.langMain } : {}),
          ...(typeof raw.loader === "string" ? { loader: raw.loader } : {}),
          ...(typeof raw.capabilities === "string" ? { capabilities: raw.capabilities } : {}),
          ...(typeof raw.listener === "string" ? { listener: raw.listener } : {}),
          ...(typeof raw.debugProtocol === "string" ? { debugProtocol: raw.debugProtocol } : {}),
          ...(typeof raw.testProtocol === "string" ? { testProtocol: raw.testProtocol } : {}),
        };
        if (resolvedModules.loader) {
          resolvedCollectionDir = path.dirname(resolvedModules.loader);
        } else if (resolvedModules.langMain) {
          resolvedCollectionDir = path.dirname(path.dirname(resolvedModules.langMain));
        }
      }
    } catch {
      // Older Racket or malformed probe output; leave resolvedModules undefined
    }
  }

  const warnings: string[] = [];
  if (mdlRacketPath) {
    if (!resolvedCollectionDir) {
      warnings.push(
        `Could not verify which 'mdl' collection directory Racket resolved for mdl.runtime.mdlRacketPath (${mdlRacketPath}). Inspect 'raco pkg show mdl'.`
      );
    } else {
      let realCfg = path.resolve(mdlRacketPath);
      let realCol = path.resolve(resolvedCollectionDir);
      try {
        realCfg = fs.realpathSync(realCfg);
        realCol = fs.realpathSync(realCol);
      } catch {
        // Keep resolved paths if realpath fails
      }
      const rel = path.relative(realCfg, realCol);
      const within = rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
      if (!within) {
        warnings.push(
          `Resolved 'mdl' collection (${resolvedCollectionDir}) is outside configured mdl.runtime.mdlRacketPath (${mdlRacketPath}). A linked or installed package may be shadowing your checkout; inspect 'raco pkg show mdl'.`
        );
      }
    }
  }
  if (!listenerSupported || !debugSupported) {
    warnings.push(
      `Installed 'mdl' collection lacks full interactive/debugger support (listener=${listenerSupported}, debugger=${debugSupported}). Inspect 'raco pkg show mdl' or configure mdl.runtime.mdlRacketPath.`
    );
  }

  const compatibilityStatus: "verified" | "partial" | "unverified" =
    listenerSupported && debugSupported && warnings.length === 0
      ? "verified"
      : listenerSupported || debugSupported || warnings.length > 0
        ? "partial"
        : "unverified";

  return {
    ok: true,
    capabilities: {
      racketPath,
      racketVersion: version,
      vmKind,
      mdlRacketPath,
      resolvedCollectionDir,
      resolvedModules,
      packageVersion,
      listenerProtocolVersions,
      debugProtocolVersions,
      testProtocolVersions,
      compatibilityStatus,
      warnings,
      langMdlSupported: true,
      loaderSupported: true,
      listenerSupported,
      debugSupported,
      testSupported,
      listenerCapabilities,
    },
    message: `Racket v${version} (${vmKind}) with MDL-Racket ready.`,
  };
}
