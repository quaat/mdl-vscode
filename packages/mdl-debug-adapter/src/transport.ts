import { encodeFrame, FrameParser, MAX_FRAME_BYTES } from "@mdl-tools/runtime";
import { DapEvent, DapRequest, DapResponse, DapSession } from "./dap";

const IMMEDIATE_COMMANDS = new Set(["disconnect", "terminate", "pause"]);

export interface DapStdioTransportOptions {
  session: DapSession;
  stdin: NodeJS.ReadableStream;
  stderr: NodeJS.WritableStream;
  onExit: (exitCode: number) => void;
}

export interface DapStdioTransport {
  shutdown: (exitCode: number) => void;
}

export function createDapMessageSender(
  stdout: NodeJS.WritableStream,
  stderr: NodeJS.WritableStream
): (msg: DapResponse | DapEvent) => void {
  return (msg: DapResponse | DapEvent): void => {
    try {
      stdout.write(encodeFrame(msg as unknown as Record<string, unknown>, MAX_FRAME_BYTES));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      stderr.write(`DAP send error: ${detail}\n`);
    }
  };
}

export function attachDapStdioTransport(options: DapStdioTransportOptions): DapStdioTransport {
  const { session, stdin, stderr, onExit } = options;
  let chain: Promise<void> = Promise.resolve();
  let shuttingDown = false;
  let failed = false;

  const shutdown = (exitCode: number): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void session
      .dispose()
      .catch((err) => {
        const detail = err instanceof Error ? err.message : String(err);
        stderr.write(`DAP dispose error: ${detail}\n`);
      })
      .finally(() => {
        onExit(exitCode);
      });
  };

  const parser = new FrameParser(
    (msg) => {
      if (failed || shuttingDown) {
        return;
      }
      if (msg.type === "request" && typeof msg.command === "string") {
        const req = msg as unknown as DapRequest;
        if (IMMEDIATE_COMMANDS.has(req.command)) {
          void session.handleRequest(req).catch((err) => {
            const detail = err instanceof Error ? err.message : String(err);
            stderr.write(`DAP immediate request error: ${detail}\n`);
          });
          return;
        }
        chain = chain
          .then(() => session.handleRequest(req))
          .catch((err) => {
            const detail = err instanceof Error ? err.message : String(err);
            stderr.write(`DAP request error: ${detail}\n`);
          });
      }
    },
    (err) => {
      failed = true;
      stderr.write(`DAP frame error (${err.code}): ${err.message}\n`);
      shutdown(1);
    }
  );

  stdin.on("data", (chunk: Buffer | string) => {
    if (failed || shuttingDown) {
      return;
    }
    parser.feed(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  });

  stdin.on("end", () => {
    if (shuttingDown) {
      return;
    }
    chain = chain
      .then(() => {
        shutdown(0);
      })
      .catch((err) => {
        const detail = err instanceof Error ? err.message : String(err);
        stderr.write(`DAP chain error: ${detail}\n`);
        shutdown(1);
      });
  });

  return { shutdown };
}
