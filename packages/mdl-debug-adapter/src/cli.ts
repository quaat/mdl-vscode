#!/usr/bin/env node
import { encodeFrame, FrameParser, MAX_FRAME_BYTES } from "@mdl-tools/runtime";
import { DapEvent, DapRequest, DapResponse, DapSession } from "./dap";

const IMMEDIATE_COMMANDS = new Set(["disconnect", "terminate", "pause"]);

function sendMessage(msg: DapResponse | DapEvent): void {
  try {
    process.stdout.write(
      encodeFrame(msg as unknown as Record<string, unknown>, MAX_FRAME_BYTES)
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(`DAP send error: ${detail}\n`);
  }
}

const session = new DapSession(sendMessage);
let chain: Promise<void> = Promise.resolve();
let shuttingDown = false;

function shutdown(exitCode: number): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  void session
    .dispose()
    .catch((err) => {
      const detail = err instanceof Error ? err.message : String(err);
      process.stderr.write(`DAP dispose error: ${detail}\n`);
    })
    .finally(() => {
      process.exit(exitCode);
    });
}

const parser = new FrameParser(
  (msg) => {
    if (msg.type === "request" && typeof msg.command === "string") {
      const req = msg as unknown as DapRequest;
      if (IMMEDIATE_COMMANDS.has(req.command)) {
        void session.handleRequest(req).catch((err) => {
          const detail = err instanceof Error ? err.message : String(err);
          process.stderr.write(`DAP immediate request error: ${detail}\n`);
        });
        return;
      }
      chain = chain
        .then(() => session.handleRequest(req))
        .catch((err) => {
          const detail = err instanceof Error ? err.message : String(err);
          process.stderr.write(`DAP request error: ${detail}\n`);
        });
    }
  },
  (err) => {
    process.stderr.write(`DAP frame error (${err.code}): ${err.message}\n`);
  }
);

process.stdin.on("data", (chunk: Buffer) => {
  parser.feed(chunk);
});

process.stdin.on("end", () => {
  chain = chain
    .then(() => session.dispose())
    .catch((err) => {
      const detail = err instanceof Error ? err.message : String(err);
      process.stderr.write(`DAP dispose error: ${detail}\n`);
    })
    .finally(() => process.exit(0));
});

for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(sig, () => {
    shutdown(0);
  });
}

process.on("uncaughtException", (err) => {
  process.stderr.write(`DAP uncaughtException: ${err.stack ?? err.message}\n`);
  shutdown(1);
});

process.on("unhandledRejection", (reason) => {
  const detail = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
  process.stderr.write(`DAP unhandledRejection: ${detail}\n`);
  shutdown(1);
});
