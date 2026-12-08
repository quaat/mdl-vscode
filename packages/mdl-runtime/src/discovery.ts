import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { ListenerCapabilities } from "./protocol";
import { ProcessAdapter, ProbeResult, RuntimeConfig, RuntimeVmKind } from "./types";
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
  timeoutMs: number
): Promise<{
  timedOut: boolean;
  spawnError?: NodeJS.ErrnoException;
  exitCode: number | null;
  stdout: string;
  stderr: string;
}> {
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

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (handle.pid !== undefined) {
        void adapter.killProcessTree(handle.pid, "SIGKILL");
      } else {
        handle.kill("SIGKILL");
      }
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
  resolveExecutable: (configured?: string) => string = resolveTrustedExecutable
): Promise<ProbeResult> {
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
  const timeoutMs = config.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const env = buildSafeSpawnEnv(config.env);

  const verRes = await runBoundedProbeCommand(adapter, racketPath, ["--version"], env, timeoutMs);
  if (verRes.timedOut) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: `Racket version probe timed out after ${timeoutMs}ms.`,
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

  const mdlRes = await runBoundedProbeCommand(adapter, racketPath, probeArgs, env, timeoutMs);
  if (mdlRes.timedOut) {
    return {
      ok: false,
      errorCode: "PROBE_TIMEOUT",
      message: `MDL-Racket capability probe timed out after ${timeoutMs}ms.`,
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
  let listenerCapabilities: ListenerCapabilities | undefined;
  const capArgs: string[] = [];
  if (mdlRacketPath) {
    capArgs.push("-S", mdlRacketPath);
  }
  capArgs.push("-l", "mdl/capabilities");
  const capRes = await runBoundedProbeCommand(adapter, racketPath, capArgs, env, timeoutMs);
  if (!capRes.timedOut && !capRes.spawnError && capRes.exitCode === 0) {
    try {
      const parsed = JSON.parse(capRes.stdout.trim()) as Partial<ListenerCapabilities> & {
        debugSupported?: unknown;
      };
      if (parsed && parsed.persistentSession === true && Array.isArray(parsed.protocolVersions)) {
        listenerSupported = true;
        listenerCapabilities = parsed as ListenerCapabilities;
      }
      if (parsed && parsed.debugSupported === true) {
        debugSupported = true;
      }
    } catch {
      // Older or non-conforming mdl-racket installation; keep listenerSupported = false
    }
  }

  return {
    ok: true,
    capabilities: {
      racketPath,
      racketVersion: version,
      vmKind,
      mdlRacketPath,
      langMdlSupported: true,
      loaderSupported: true,
      listenerSupported,
      debugSupported,
      listenerCapabilities,
    },
    message: `Racket v${version} (${vmKind}) with MDL-Racket ready.`,
  };
}
