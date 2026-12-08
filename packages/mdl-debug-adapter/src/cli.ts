#!/usr/bin/env node
import { encodeFrame, FrameParser } from "@mdl-tools/runtime";
import { DapEvent, DapRequest, DapResponse, DapSession } from "./dap";

function sendMessage(msg: DapResponse | DapEvent): void {
  process.stdout.write(encodeFrame(msg as unknown as Record<string, unknown>));
}

const session = new DapSession(sendMessage);
let chain: Promise<void> = Promise.resolve();

const parser = new FrameParser(
  (msg) => {
    if (msg.type === "request" && typeof msg.command === "string") {
      const req = msg as unknown as DapRequest;
      chain = chain.then(() => session.handleRequest(req));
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
  chain = chain.then(() => session.dispose()).finally(() => process.exit(0));
});
