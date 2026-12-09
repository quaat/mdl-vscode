#!/usr/bin/env node
import { DapSession } from "./dap";
import { attachDapStdioTransport, createDapMessageSender } from "./transport";

const sendMessage = createDapMessageSender(process.stdout, process.stderr);
const session = new DapSession(sendMessage);
const transport = attachDapStdioTransport({
  session,
  stdin: process.stdin,
  stderr: process.stderr,
  onExit: (code) => process.exit(code),
});

for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(sig, () => {
    transport.shutdown(0);
  });
}

process.on("uncaughtException", (err) => {
  process.stderr.write(`DAP uncaughtException: ${err.stack ?? err.message}\n`);
  transport.shutdown(1);
});

process.on("unhandledRejection", (reason) => {
  const detail = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
  process.stderr.write(`DAP unhandledRejection: ${detail}\n`);
  transport.shutdown(1);
});
