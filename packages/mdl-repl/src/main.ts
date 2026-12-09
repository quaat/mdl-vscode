import * as fs from "node:fs";
import * as readline from "node:readline";
import { MdlListenerSession, probeRuntime } from "@mdl-tools/runtime";
import { CliOptions, CliUsageError, parseCliArgs, USAGE } from "./args";
import { extractFormForEditor } from "./editor";
import { MdlRepl } from "./repl";
import { VERSION } from "./version";

const SIGNAL_EXIT_CODES: Record<string, number> = { SIGHUP: 129, SIGTERM: 143 };

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (c: Buffer | string) => {
      chunks.push(typeof c === "string" ? Buffer.from(c, "utf8") : c);
    });
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}

async function runCheck(opts: CliOptions): Promise<number> {
  const probe = await probeRuntime({ racketPath: opts.racketPath, mdlRacketPath: opts.mdlRacketPath });
  if (!probe.ok || !probe.capabilities) {
    process.stdout.write(`FAIL ${probe.errorCode ?? "PROBE_FAILED"}: ${probe.message}\n`);
    if (probe.stderr) process.stdout.write(probe.stderr.trimEnd() + "\n");
    return 1;
  }
  const caps = probe.capabilities;
  process.stdout.write(`racket:      ${caps.racketPath} (v${caps.racketVersion}, ${caps.vmKind})\n`);
  process.stdout.write(
    `mdl-racket:  ${caps.mdlRacketPath ? `-S ${caps.mdlRacketPath}` : "installed 'mdl' Racket package"}` +
      `${caps.listenerCapabilities?.packageVersion ? ` (version ${caps.listenerCapabilities.packageVersion})` : ""}\n`
  );
  if (!caps.listenerSupported) {
    process.stdout.write("listener:    NOT SUPPORTED (mdl/listener-protocol missing; upgrade mdl-racket)\n");
    return 1;
  }
  const lc = caps.listenerCapabilities;
  process.stdout.write(
    `listener:    protocol ${lc?.protocolVersions.join(", ") ?? "?"}; load modes ${lc?.supportedLoadModes.join(", ") ?? "?"}; ` +
      `interrupt ${lc?.interruptSupported ? "yes" : "no"}; program input ${lc?.programInputSupported ? "yes" : "no"}\n`
  );
  process.stdout.write("OK\n");
  return 0;
}

async function runRepl(opts: CliOptions): Promise<number> {
  let isDir = false;
  try {
    isDir = fs.statSync(opts.rootDir).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    process.stderr.write(`mdl-repl: session root is not a directory: ${opts.rootDir}\n`);
    return 2;
  }

  const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const history: string[] = [];
  const createReadline = (): readline.Interface =>
    readline.createInterface({
      input: process.stdin,
      output: tty ? process.stdout : undefined,
      terminal: tty,
      historySize: tty ? 1000 : 0,
      history: tty ? history : undefined,
    });
  let rl = createReadline();
  let rlClosed = false;

  const repl = new MdlRepl({
    rootDir: opts.rootDir,
    config: { racketPath: opts.racketPath, mdlRacketPath: opts.mdlRacketPath },
    showTypes: opts.showTypes,
    banner: opts.banner,
    interactiveTty: tty,
    createSession: (rootDir, config) => new MdlListenerSession({ rootDir, config }),
    io: {
      stdout: (text) => {
        process.stdout.write(text);
      },
      stderr: (text) => {
        process.stderr.write(text);
      },
      prompt: (text) => {
        if (!opts.prompt) return;
        if (tty) {
          rl.setPrompt(text);
          rl.prompt(true);
        } else {
          process.stdout.write(text);
        }
      },
      // Flow control is best effort: after end of input the interface is closed.
      pauseInput: () => {
        if (!rlClosed) rl.pause();
      },
      resumeInput: () => {
        if (!rlClosed) rl.resume();
      },
    },
  });

  const onInterrupt = (): void => {
    if (tty) {
      // Clear any partially typed line before reporting/prompting again.
      rl.write("", { ctrl: true, name: "e" });
      rl.write("", { ctrl: true, name: "u" });
    }
    repl.handleInterrupt();
  };
  let finished = false;
  const wire = (iface: readline.Interface): void => {
    iface.on("line", (line) => repl.handleLine(line));
    iface.on("SIGINT", onInterrupt);
    iface.on("close", () => {
      rlClosed = true;
      if (tty && !finished && repl.getPhase() === "busy-eval") {
        // Ctrl-D on a terminal while a program runs means end of *program*
        // input (like ':eof'), not end of the REPL session: keep reading.
        repl.handleLine(":eof");
        rl = createReadline();
        rlClosed = false;
        wire(rl);
        return;
      }
      repl.handleEof();
    });
  };
  wire(rl);
  process.on("SIGINT", onInterrupt);
  for (const sig of ["SIGTERM", "SIGHUP"] as const) {
    process.on(sig, () => {
      void repl.close(SIGNAL_EXIT_CODES[sig]);
    });
  }
  process.stdout.on("error", () => {
    // Reader went away (e.g. EPIPE): shut the listener down instead of crashing.
    void repl.close(0);
  });
  process.on("exit", () => repl.disposeNow());

  await repl.start();
  const code = await repl.closed;
  finished = true;
  rl.close();
  return code;
}

async function main(): Promise<number> {
  let opts: CliOptions;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof CliUsageError) {
      process.stderr.write(`mdl-repl: ${err.message}\n`);
      return 2;
    }
    throw err;
  }
  switch (opts.mode.kind) {
    case "help":
      process.stdout.write(USAGE);
      return 0;
    case "version":
      process.stdout.write(`mdl-repl ${VERSION}\n`);
      return 0;
    case "check":
      return runCheck(opts);
    case "form": {
      const text = await readStdin();
      process.stdout.write(JSON.stringify(extractFormForEditor(text, opts.mode.which, opts.mode.offset)) + "\n");
      return 0;
    }
    case "repl":
      return runRepl(opts);
  }
}

main().then(
  (code) => {
    process.exitCode = code;
    // Readline/stdin handles may keep the loop alive; exit explicitly once flushed.
    setImmediate(() => process.exit(code));
  },
  (err: unknown) => {
    process.stderr.write(`mdl-repl: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    process.exit(1);
  }
);
