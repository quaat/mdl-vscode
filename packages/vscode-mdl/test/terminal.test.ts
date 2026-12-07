import * as assert from "node:assert";
import type * as vscode from "vscode";
import {
  MdlRuntimeRunner,
  ProcessAdapter,
  SpawnedProcessHandle,
} from "@mdl-tools/runtime";
import {
  EXECUTION_COMPLETE_HINT,
  PtyEmitter,
  TerminalDiagnosticSink,
  createExecutionPty,
} from "../src/runtime/terminalPty";

function makeMockEmitter<T>(): PtyEmitter<T> & {
  items: T[];
  disposed: boolean;
} {
  const items: T[] = [];
  const obj = {
    items,
    disposed: false,
    event: (() => ({ dispose: () => {} })) as unknown as vscode.Event<T>,
    fire(data: T) {
      items.push(data);
    },
    dispose() {
      obj.disposed = true;
    },
  };
  return obj;
}

function makeStubDiagSink(): TerminalDiagnosticSink {
  let gen = 0;
  return {
    nextGeneration: () => ++gen,
    clearAll: () => {},
    publishIfCurrent: () => {},
  };
}

function createHarness(
  onSpawn: (emit: {
    stdout: (s: string) => void;
    stderr: (s: string) => void;
    exit: (code: number | null, signal?: NodeJS.Signals | null) => void;
    error: (err: Error) => void;
    stdinWrites: string[];
    stdinEnded: () => boolean;
    killedSignals: string[];
  }) => void
) {
  const stdinWrites: string[] = [];
  const killedSignals: string[] = [];
  let stdinEndedFlag = false;
  let killCount = 0;

  const adapter: ProcessAdapter = {
    spawn: () => {
      let stdoutL: ((b: Buffer) => void) | undefined;
      let stderrL: ((b: Buffer) => void) | undefined;
      let exitL: ((code: number | null, sig: NodeJS.Signals | null) => void) | undefined;
      let errL: ((err: Error) => void) | undefined;

      const handle: SpawnedProcessHandle = {
        pid: 4242,
        onStdout: (l) => {
          stdoutL = l;
        },
        onStderr: (l) => {
          stderrL = l;
        },
        onExit: (l) => {
          exitL = l;
        },
        onError: (l) => {
          errL = l;
        },
        writeStdin: (d) => {
          stdinWrites.push(d);
        },
        endStdin: () => {
          stdinEndedFlag = true;
        },
        kill: (sig) => {
          killedSignals.push(String(sig ?? "SIGTERM"));
          return true;
        },
      };

      queueMicrotask(() => {
        onSpawn({
          stdout: (s) => stdoutL?.(Buffer.from(s, "utf8")),
          stderr: (s) => stderrL?.(Buffer.from(s, "utf8")),
          exit: (code, signal = null) => exitL?.(code, signal),
          error: (err) => errL?.(err),
          stdinWrites,
          stdinEnded: () => stdinEndedFlag,
          killedSignals,
        });
      });

      return handle;
    },
    killProcessTree: (_pid, sig) => {
      killCount += 1;
      killedSignals.push(String(sig ?? "SIGTERM"));
      return Promise.resolve();
    },
  };

  const runner = new MdlRuntimeRunner(adapter, () => "/usr/bin/racket");
  return {
    runner,
    stdinWrites,
    killedSignals,
    getKillCount: () => killCount,
    isStdinEnded: () => stdinEndedFlag,
  };
}

describe("Terminal Output Retention & Lifecycle (0.5.1)", () => {
  it("preserves stdout, summary, and close hint on success without firing onDidClose", async () => {
    const h = createHarness((emit) => {
      emit.stdout("Hello, World!\n");
      emit.exit(0);
    });
    const writeEm = makeMockEmitter<string>();
    const closeEm = makeMockEmitter<number | void>();
    const handle = createExecutionPty(
      h.runner,
      "/ws/main.mdl",
      "/ws",
      "lang-mdl",
      [],
      undefined,
      makeStubDiagSink(),
      {
        isTrusted: () => true,
        readRuntimeConfig: () => ({}),
        createFileUri: (p) => ({ fsPath: p } as vscode.Uri),
        createWriteEmitter: () => writeEm,
        createCloseEmitter: () => closeEm,
      }
    );

    handle.pty.open(undefined);
    const outcome = await handle.outcome;
    assert.strictEqual(outcome.status, "success");
    assert.strictEqual(handle.getState(), "completed");
    assert.strictEqual(closeEm.items.length, 0, "onDidClose must not fire on subprocess exit");
    assert.strictEqual(writeEm.disposed, false);
    assert.strictEqual(closeEm.disposed, false);
    assert.strictEqual(h.runner.getActiveSessionIds().length, 0);

    const text = writeEm.items.join("");
    assert.ok(text.includes("Hello, World!"));
    assert.ok(text.includes("Finished: status=success, exitCode=0"));
    assert.ok(text.includes(EXECUTION_COMPLETE_HINT.trim()));

    // Keyboard input after completion must not reach terminated subprocess
    handle.pty.handleInput?.("ignored\r");
    handle.pty.handleInput?.("\x03");
    handle.pty.handleInput?.("\x04");
    assert.deepStrictEqual(h.stdinWrites, []);
    assert.strictEqual(h.isStdinEnded(), false);
    assert.strictEqual(h.getKillCount(), 0);

    // Manual close disposes emitters without cancelling an already completed process
    handle.pty.close();
    assert.strictEqual(handle.getState(), "closed");
    assert.strictEqual(writeEm.disposed, true);
    assert.strictEqual(closeEm.disposed, true);
    assert.strictEqual(h.getKillCount(), 0);
  });

  it("preserves stderr and non-zero exit status without closing terminal", async () => {
    const h = createHarness((emit) => {
      emit.stderr("mdl-div: division by zero\n");
      emit.exit(1);
    });
    const writeEm = makeMockEmitter<string>();
    const closeEm = makeMockEmitter<number | void>();
    const handle = createExecutionPty(
      h.runner,
      "/ws/fail.mdl",
      "/ws",
      "lang-mdl",
      [],
      undefined,
      makeStubDiagSink(),
      {
        isTrusted: () => true,
        readRuntimeConfig: () => ({}),
        createFileUri: (p) => ({ fsPath: p } as vscode.Uri),
        createWriteEmitter: () => writeEm,
        createCloseEmitter: () => closeEm,
      }
    );

    handle.pty.open(undefined);
    const outcome = await handle.outcome;
    assert.strictEqual(outcome.status, "runtime-failure");
    assert.strictEqual(outcome.exitCode, 1);
    assert.strictEqual(closeEm.items.length, 0);
    const text = writeEm.items.join("");
    assert.ok(text.includes("mdl-div: division by zero"));
    assert.ok(text.includes("Finished: status=runtime-failure, exitCode=1"));
    assert.ok(text.includes(EXECUTION_COMPLETE_HINT.trim()));
    handle.pty.close();
    assert.strictEqual(writeEm.disposed, true);
  });

  it("keeps terminal open and displays launch errors on synchronous runner.start failure", async () => {
    const runner = new MdlRuntimeRunner(
      undefined,
      () => {
        throw new Error("Racket executable not found");
      }
    );
    const writeEm = makeMockEmitter<string>();
    const closeEm = makeMockEmitter<number | void>();
    const handle = createExecutionPty(
      runner,
      "/ws/main.mdl",
      "/ws",
      "lang-mdl",
      [],
      undefined,
      makeStubDiagSink(),
      {
        isTrusted: () => true,
        readRuntimeConfig: () => ({}),
        createFileUri: (p) => ({ fsPath: p } as vscode.Uri),
        createWriteEmitter: () => writeEm,
        createCloseEmitter: () => closeEm,
      }
    );

    handle.pty.open(undefined);
    const outcome = await handle.outcome;
    assert.strictEqual(outcome.status, "infrastructure-failure");
    assert.strictEqual(handle.getState(), "completed");
    assert.strictEqual(closeEm.items.length, 0);
    const text = writeEm.items.join("");
    assert.ok(text.includes("Launch failed: Racket executable not found"));
    assert.ok(text.includes(EXECUTION_COMPLETE_HINT.trim()));
    handle.pty.close();
    assert.strictEqual(writeEm.disposed, true);
  });

  it("cancels active subprocess when user manually closes running terminal", async () => {
    let emitRef: { exit: (c: number | null, s?: NodeJS.Signals | null) => void } | undefined;
    const h = createHarness((emit) => {
      emitRef = emit;
    });
    const writeEm = makeMockEmitter<string>();
    const closeEm = makeMockEmitter<number | void>();
    const handle = createExecutionPty(
      h.runner,
      "/ws/long.mdl",
      "/ws",
      "lang-mdl",
      [],
      undefined,
      makeStubDiagSink(),
      {
        isTrusted: () => true,
        readRuntimeConfig: () => ({}),
        createFileUri: (p) => ({ fsPath: p } as vscode.Uri),
        createWriteEmitter: () => writeEm,
        createCloseEmitter: () => closeEm,
      }
    );

    handle.pty.open(undefined);
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(handle.getState(), "running");

    handle.pty.close();
    assert.strictEqual(handle.getState(), "closed");
    assert.strictEqual(h.getKillCount(), 1);
    assert.strictEqual(writeEm.disposed, true);
    assert.strictEqual(closeEm.disposed, true);

    emitRef?.exit(null, "SIGTERM");
    const outcome = await handle.outcome;
    assert.strictEqual(outcome.status, "cancelled");
    assert.strictEqual(h.runner.getActiveSessionIds().length, 0);

    // Repeated close is idempotent
    handle.pty.close();
  });

  it("supports repeated executions and manual closures without leaking sessions or state", async () => {
    const h = createHarness((emit) => {
      emit.stdout("OK\n");
      emit.exit(0);
    });
    for (let i = 0; i < 3; i++) {
      const writeEm = makeMockEmitter<string>();
      const closeEm = makeMockEmitter<number | void>();
      const handle = createExecutionPty(
        h.runner,
        `/ws/run-${i}.mdl`,
        "/ws",
        "lang-mdl",
        [],
        undefined,
        makeStubDiagSink(),
        {
          isTrusted: () => true,
          readRuntimeConfig: () => ({}),
          createFileUri: (p) => ({ fsPath: p } as vscode.Uri),
          createWriteEmitter: () => writeEm,
          createCloseEmitter: () => closeEm,
        }
      );
      handle.pty.open(undefined);
      const out = await handle.outcome;
      assert.strictEqual(out.status, "success");
      assert.strictEqual(closeEm.items.length, 0);
      assert.strictEqual(h.runner.getActiveSessionIds().length, 0);
      handle.pty.close();
      assert.strictEqual(writeEm.disposed, true);
    }
  });

  it("handles split CRLF chunks without double newlines", async () => {
    const h = createHarness((emit) => {
      emit.stdout("line1\r");
      emit.stdout("\nline2\r\n");
      emit.exit(0);
    });
    const writeEm = makeMockEmitter<string>();
    const closeEm = makeMockEmitter<number | void>();
    const handle = createExecutionPty(
      h.runner,
      "/ws/split.mdl",
      "/ws",
      "lang-mdl",
      [],
      undefined,
      makeStubDiagSink(),
      {
        isTrusted: () => true,
        readRuntimeConfig: () => ({}),
        createFileUri: (p) => ({ fsPath: p } as vscode.Uri),
        createWriteEmitter: () => writeEm,
        createCloseEmitter: () => closeEm,
      }
    );
    handle.pty.open(undefined);
    const out = await handle.outcome;
    assert.strictEqual(out.status, "success");
    const joined = writeEm.items.join("");
    assert.ok(joined.includes("line1\r\nline2\r\n"), `Unexpected CRLF output: ${JSON.stringify(joined)}`);
    assert.ok(!joined.includes("line1\r\r\n"), "Split CRLF must not produce \\r\\r\\n");
    handle.pty.close();
  });
});
