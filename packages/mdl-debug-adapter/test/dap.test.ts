import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DapEvent, DapResponse, DapSession } from "../src/dap";

const MDL_RACKET_WORKTREE =
  process.env.MDL_RACKET_DIR ||
  path.resolve(__dirname, "../../../../.cache/corpora/mdl_racket_debugger");

function hasM6bRacket(): boolean {
  const exists = fs.existsSync(
    path.join(MDL_RACKET_WORKTREE, "mdl/debug-protocol.rkt")
  );
  if (!exists && process.env.MDL_REQUIRE_DEBUGGER === "1") {
    throw new Error(
      `MDL_REQUIRE_DEBUGGER=1 but mdl/debug-protocol.rkt not found at ${MDL_RACKET_WORKTREE}`
    );
  }
  return exists;
}

class TestDapHarness {
  public readonly messages: Array<DapResponse | DapEvent> = [];
  private seq = 1;
  private readonly waiters: Array<() => void> = [];
  public readonly session: DapSession;

  constructor() {
    this.session = new DapSession((msg) => {
      this.messages.push(msg);
      const copy = this.waiters.splice(0, this.waiters.length);
      for (const w of copy) w();
    });
  }

  public async request(
    command: string,
    args?: Record<string, unknown>
  ): Promise<DapResponse> {
    const reqSeq = this.seq++;
    await this.session.handleRequest({
      seq: reqSeq,
      type: "request",
      command,
      arguments: args,
    });
    const resp = this.messages.find(
      (m): m is DapResponse =>
        m.type === "response" && m.request_seq === reqSeq
    );
    assert.ok(resp, `Missing DAP response for ${command}`);
    return resp;
  }

  public async waitForEvent(
    eventName: string,
    afterIndex = 0,
    timeoutMs = 10_000
  ): Promise<{ event: DapEvent; index: number }> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      for (let i = afterIndex; i < this.messages.length; i++) {
        const msg = this.messages[i];
        if (msg.type === "event" && msg.event === eventName) {
          return { event: msg, index: i };
        }
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out waiting for DAP event '${eventName}'`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => resolve(), Math.min(remaining, 100));
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

describe("@mdl-tools/debug-adapter DAP Session", function () {
  this.timeout(45_000);

  it("handles initialize and rejects launch without program", async () => {
    const h = new TestDapHarness();
    const init = await h.request("initialize");
    assert.equal(init.success, true);
    assert.equal(init.body?.supportsConfigurationDoneRequest, true);
    assert.equal(init.body?.supportsTerminateRequest, true);

    const launch = await h.request("launch", {});
    assert.equal(launch.success, false);
    assert.match(launch.message ?? "", /program|entryFile/);

    const unknown = await h.request("bogusCommand", {});
    assert.equal(unknown.success, false);
  });

  it("debugs #lang mdl program with breakpoints, stackTrace, scopes, variables, stepIn, and continue", async function () {
    if (!hasM6bRacket()) {
      this.skip();
      return;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-dap-lang-"));
    try {
      const prog = path.join(tmp, "rec.mdl");
      fs.writeFileSync(
        prog,
        [
          "#lang mdl",
          "<SETG G-VAL '(10 20)>",
          "<DEFINE SUM (N)",
          "  <COND (<L=? .N 0> 0)",
          "        (T <+ .N <SUM <- .N 1>>>)>>",
          "<PRIN1 <SUM 2>>",
          "<CRLF>",
          "",
        ].join("\n"),
        "utf8"
      );

      const h = new TestDapHarness();
      assert.equal((await h.request("initialize")).success, true);
      assert.equal(
        (
          await h.request("launch", {
            program: prog,
            rootDir: tmp,
            mdlRacketPath: MDL_RACKET_WORKTREE,
          })
        ).success,
        true
      );

      const bpRes = await h.request("setBreakpoints", {
        source: { path: prog },
        breakpoints: [{ line: 4 }],
      });
      assert.equal(bpRes.success, true);

      assert.equal((await h.request("configurationDone")).success, true);
      const stop1 = await h.waitForEvent("stopped");
      assert.equal(stop1.event.body?.reason, "breakpoint");

      const threadsRes = await h.request("threads");
      assert.equal((threadsRes.body?.threads as unknown[]).length, 1);

      const stackRes = await h.request("stackTrace", { threadId: 1 });
      const frames = stackRes.body?.stackFrames as Array<{
        id: number;
        name: string;
      }>;
      assert.ok(frames.length >= 2);

      const scopesRes = await h.request("scopes", { frameId: frames[0].id });
      const scopes = scopesRes.body?.scopes as Array<{
        name: string;
        variablesReference: number;
      }>;
      assert.deepEqual(
        scopes.map((s) => s.name),
        ["Locals", "Globals", "OBLISTs"]
      );

      const localsRes = await h.request("variables", {
        variablesReference: scopes[0].variablesReference,
      });
      const localVars = localsRes.body?.variables as Array<{ name: string }>;
      assert.ok(localVars.some((v) => v.name === "N"));

      const afterStop1 = stop1.index + 1;
      assert.equal((await h.request("stepIn", { threadId: 1 })).success, true);
      const stop2 = await h.waitForEvent("stopped", afterStop1);
      assert.equal(stop2.event.body?.reason, "step");

      assert.equal(
        (
          await h.request("setBreakpoints", {
            source: { path: prog },
            breakpoints: [],
          })
        ).success,
        true
      );
      const afterStop2 = stop2.index + 1;
      assert.equal((await h.request("continue", { threadId: 1 })).success, true);
      const exited = await h.waitForEvent("exited", afterStop2);
      assert.equal(exited.event.body?.exitCode, 0);

      assert.equal((await h.request("terminate")).success, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("debugs historical FLOAD program with pending breakpoints and exception stop", async function () {
    if (!hasM6bRacket()) {
      this.skip();
      return;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-dap-fload-"));
    try {
      const lib = path.join(tmp, "lib.mud");
      const main = path.join(tmp, "main.mud");
      fs.writeFileSync(lib, "<DEFINE BOOM (X)\n  </ .X 0>>\n", "utf8");
      fs.writeFileSync(main, '<FLOAD "lib.mud">\n<BOOM 5>\n', "utf8");

      const h = new TestDapHarness();
      assert.equal((await h.request("initialize")).success, true);
      assert.equal(
        (
          await h.request("launch", {
            program: main,
            rootDir: tmp,
            mode: "fload-loader",
            mdlRacketPath: MDL_RACKET_WORKTREE,
          })
        ).success,
        true
      );

      const bpRes = await h.request("setBreakpoints", {
        source: { path: lib },
        breakpoints: [{ line: 2 }],
      });
      const bps = bpRes.body?.breakpoints as Array<{ verified: boolean }>;
      assert.equal(bps[0].verified, false);

      assert.equal((await h.request("configurationDone")).success, true);
      const stopBp = await h.waitForEvent("stopped");
      assert.equal(stopBp.event.body?.reason, "breakpoint");

      const afterBp = stopBp.index + 1;
      assert.equal((await h.request("continue", { threadId: 1 })).success, true);
      const stopExc = await h.waitForEvent("stopped", afterBp);
      assert.equal(stopExc.event.body?.reason, "exception");

      const afterExc = stopExc.index + 1;
      assert.equal((await h.request("continue", { threadId: 1 })).success, true);
      const exited = await h.waitForEvent("exited", afterExc);
      assert.equal(exited.event.body?.exitCode, 1);

      assert.equal((await h.request("terminate")).success, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
