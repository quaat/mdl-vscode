import * as assert from "node:assert";
import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { URI } from "vscode-uri";

class LspTestClient {
  private proc: ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  public notifications: Array<{ method: string; params: unknown }> = [];
  private notifWaiters: Array<(n: { method: string; params: unknown }) => void> = [];

  constructor(serverPath: string) {
    this.proc = spawn(process.execPath, [serverPath, "--stdio"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) break;
      const header = this.buffer.slice(0, headerEnd).toString("ascii");
      const m = header.match(/Content-Length:\s*(\d+)/i);
      if (!m) break;
      const len = Number(m[1]);
      const bodyStart = headerEnd + 4;
      if (this.buffer.length < bodyStart + len) break;
      const jsonStr = this.buffer.slice(bodyStart, bodyStart + len).toString("utf8");
      this.buffer = this.buffer.slice(bodyStart + len);
      const msg = JSON.parse(jsonStr);
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) {
          p.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
        } else {
          p.resolve(msg.result);
        }
      } else if (msg.method) {
        const n = { method: msg.method, params: msg.params };
        this.notifications.push(n);
        const waiters = this.notifWaiters.splice(0);
        for (const w of waiters) w(n);
      }
    }
  }

  public send(payload: unknown): void {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
    this.proc.stdin.write(Buffer.concat([header, body]));
  }

  public request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  public notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  public waitForNotification(
    predicate: (n: { method: string; params: unknown }) => boolean,
    timeoutMs = 3000
  ): Promise<{ method: string; params: unknown }> {
    const existing = this.notifications.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for notification")), timeoutMs);
      const listener = (n: { method: string; params: unknown }) => {
        if (predicate(n)) {
          clearTimeout(timer);
          resolve(n);
        } else {
          this.notifWaiters.push(listener);
        }
      };
      this.notifWaiters.push(listener);
    });
  }

  public waitForExit(): Promise<number | null> {
    return new Promise((resolve) => {
      this.proc.once("exit", (code) => resolve(code));
    });
  }

  public dispose(): void {
    if (!this.proc.killed) {
      this.proc.kill();
    }
  }
}

describe("@mdl-tools/language-server stdio LSP protocol (M3A / M3C / M3D)", () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mdl-lsp-test-")));
  const serverPath = path.resolve(__dirname, "..", "..", "dist", "server.js");

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("handles full LSP lifecycle, UTF-16/CRLF/astral positions, navigation, semantic tokens, and shutdown", async () => {
    const defsFile = path.join(tmpDir, "defs.mud");
    const mainFile = path.join(tmpDir, "main.mud");
    fs.writeFileSync(defsFile, '<DEFINE ADD1 (X "AUX" H) #DECL ((X) FIX) <+ .X 1>>\n', "utf8");
    // Include CRLF, astral code point 𝄞 (2 UTF-16 code units), and escaped atom
    const mainContent = '; "𝄞"\r\n<FLOAD "defs.mud">\r\n<DEFINE MAIN (A\\!-B) #DECL ((A\\!-B) FIX) <ADD1 .A\\!-B>>\r\n';
    fs.writeFileSync(mainFile, mainContent, "utf8");

    const client = new LspTestClient(serverPath);
    try {
    const rootUri = URI.file(tmpDir).toString();
    const init = await client.request<{ capabilities: Record<string, unknown> }>("initialize", {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: "test" }],
      capabilities: {
        workspace: { workspaceFolders: true, configuration: false },
      },
    });
    assert.strictEqual(init.capabilities.positionEncoding, "utf-16");
    assert.strictEqual(init.capabilities.definitionProvider, true);
    assert.strictEqual(init.capabilities.referencesProvider, true);
    assert.strictEqual(init.capabilities.renameProvider, undefined); // Not implemented in M3

    client.notify("initialized", {});
    // Allow background indexing
    await new Promise((r) => setTimeout(r, 100));

    const mainUri = URI.file(mainFile).toString();
    client.notify("textDocument/didOpen", {
      textDocument: { uri: mainUri, languageId: "mdl", version: 1, text: mainContent },
    });

    const diagNotif = await client.waitForNotification(
      (n) =>
        n.method === "textDocument/publishDiagnostics" &&
        (n.params as { uri: string; version?: number }).uri === mainUri &&
        (n.params as { version?: number }).version === 1
    );
    assert.strictEqual((diagNotif.params as { diagnostics: unknown[] }).diagnostics.length, 0);

    // Hover on ADD1 on line 2
    const line2 = mainContent.split("\r\n")[2];
    const add1Char = line2.indexOf("ADD1") + 1;
    const hover = await client.request<{ contents: { value: string } }>("textDocument/hover", {
      textDocument: { uri: mainUri },
      position: { line: 2, character: add1Char },
    });
    assert.ok(hover?.contents.value.includes("ADD1"));

    // Cross-file Go to Definition on ADD1 -> defs.mud
    const defs = await client.request<Array<{ uri: string }>>("textDocument/definition", {
      textDocument: { uri: mainUri },
      position: { line: 2, character: add1Char },
    });
    assert.strictEqual(defs.length, 1);
    assert.strictEqual(defs[0].uri, URI.file(defsFile).toString());

    // Explicit mdl.inspectCandidates preserves certainty, matchKind, and ambiguity
    const inspected = await client.request<{
      definitions: { candidates: Array<{ certainty: string; uri: string }>; ambiguous: boolean };
      references: { references: Array<{ matchKind: string; certainty: string }>; hasDynamicCaveat: boolean };
    }>("workspace/executeCommand", {
      command: "mdl.inspectCandidates",
      arguments: [{ uri: mainUri, position: { line: 2, character: add1Char } }],
    });
    assert.strictEqual(inspected.definitions.candidates[0].certainty, "likely");
    assert.strictEqual(inspected.references.hasDynamicCaveat, true);
    assert.ok(inspected.references.references.some((r) => r.matchKind === "exact-binding"));

    // References & DocumentHighlights
    const refs = await client.request<Array<{ uri: string }>>("textDocument/references", {
      textDocument: { uri: mainUri },
      position: { line: 2, character: add1Char },
      context: { includeDeclaration: true },
    });
    assert.ok(refs.length >= 2);

    const highlights = await client.request<Array<{ range: unknown }>>("textDocument/documentHighlight", {
      textDocument: { uri: mainUri },
      position: { line: 2, character: add1Char },
    });
    assert.strictEqual(highlights.length, 1);

    // DocumentSymbol & WorkspaceSymbol
    const docSyms = await client.request<Array<{ name: string }>>("textDocument/documentSymbol", {
      textDocument: { uri: mainUri },
    });
    assert.ok(docSyms.some((s) => s.name === "MAIN"));

    const wsSyms = await client.request<Array<{ name: string }>>("workspace/symbol", {
      query: "ADD1",
    });
    assert.ok(wsSyms.some((s) => s.name === "ADD1"));

    // Semantic tokens
    const sem = await client.request<{ data: number[] }>("textDocument/semanticTokens/full", {
      textDocument: { uri: mainUri },
    });
    assert.ok(Array.isArray(sem.data) && sem.data.length > 0);
    assert.strictEqual(sem.data.length % 5, 0);

    // Completion preserves '.' prefix via textEdit
    const edited = mainContent + "<DEFINE C (MYX) .MY>";
    client.notify("textDocument/didChange", {
      textDocument: { uri: mainUri, version: 2 },
      contentChanges: [{ text: edited }],
    });
    const compLine = 3;
    const compChar = "<DEFINE C (MYX) .MY".length;
    const comps = await client.request<Array<{ label: string; textEdit?: { range: { start: { character: number } } } }>>(
      "textDocument/completion",
      {
        textDocument: { uri: mainUri },
        position: { line: compLine, character: compChar },
      }
    );
    const myx = comps.find((c) => c.label === "MYX");
    assert.ok(myx);
    assert.strictEqual(myx!.textEdit?.range.start.character, "<DEFINE C (MYX) .".length);

    // Rapid version bump suppresses stale v2 diagnostics when v3 arrives immediately
    client.notify("textDocument/didChange", {
      textDocument: { uri: mainUri, version: 3 },
      contentChanges: [{ text: "<NTH>" }],
    });
    const v3Diag = await client.waitForNotification(
      (n) =>
        n.method === "textDocument/publishDiagnostics" &&
        (n.params as { uri: string; version?: number }).uri === mainUri &&
        (n.params as { version?: number }).version === 3
    );
    assert.ok((v3Diag.params as { diagnostics: Array<{ code: string }> }).diagnostics.some((d) => d.code === "MDL-SEM-004"));

    // Malformed request does not crash server
    await assert.rejects(() => client.request("nonexistent/method", {}));
    const stillAlive = await client.request("textDocument/documentSymbol", {
      textDocument: { uri: mainUri },
    });
    assert.ok(Array.isArray(stillAlive));

    // Partial-invalid configuration still applies valid rule overrides & maxFileSize
    client.notify("workspace/didChangeConfiguration", {
      settings: {
        mdl: {
          analysis: { profile: "historical" },
          diagnostics: { rules: { "MDL-SEM-004": "off", "MDL-TYPO": "error" } },
          maxFileSize: 2048,
        },
      },
    });
    const large3k = "<+ 1 2>\n".repeat(400); // > 2048 chars
    client.notify("textDocument/didChange", {
      textDocument: { uri: mainUri, version: 4 },
      contentChanges: [{ text: large3k }],
    });
    const v4Diag = await client.waitForNotification(
      (n) =>
        n.method === "textDocument/publishDiagnostics" &&
        (n.params as { uri: string; version?: number }).uri === mainUri &&
        (n.params as { version?: number }).version === 4
    );
    assert.ok((v4Diag.params as { diagnostics: Array<{ code: string }> }).diagnostics.some((d) => d.code === "MDL-LIM-001"));

    // Clean shutdown + exit
    // Formatting and range formatting (M4)
    const fmtUri = URI.file(path.join(tmpDir, "fmt.mdl")).toString();
    client.notify("textDocument/didOpen", {
      textDocument: {
        uri: fmtUri,
        languageId: "mdl",
        version: 1,
        text: "<DEFINE F (X)\r\n<COND (<0? .X>\r\n1)\r\n(T\r\n2)>>\r\n",
      },
    });
    const fmtEdits = (await client.request("textDocument/formatting", {
      textDocument: { uri: fmtUri },
      options: { tabSize: 2, insertSpaces: true },
    })) as Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>;
    assert.ok(Array.isArray(fmtEdits) && fmtEdits.length > 0);
    assert.strictEqual(fmtEdits.find((e) => e.range.start.line === 1)?.newText, "  ");
    assert.strictEqual(fmtEdits.find((e) => e.range.start.line === 2)?.newText, "         ");

    // Range formatting respects tab options when mdl.format.* is not overriding
    const rangeEdits = (await client.request("textDocument/rangeFormatting", {
      textDocument: { uri: fmtUri },
      range: { start: { line: 4, character: 0 }, end: { line: 4, character: 4 } },
      options: { tabSize: 2, insertSpaces: false },
    })) as Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>;
    assert.ok(Array.isArray(rangeEdits) && rangeEdits.length === 1);
    assert.strictEqual(rangeEdits[0].range.start.line, 4);

    // Formatting abstains cleanly (returns []) on syntax errors
    const badFmtUri = URI.file(path.join(tmpDir, "badfmt.mdl")).toString();
    client.notify("textDocument/didOpen", {
      textDocument: { uri: badFmtUri, languageId: "mdl", version: 1, text: "<DEFINE BROKEN (X)\n" },
    });
    const badEdits = (await client.request("textDocument/formatting", {
      textDocument: { uri: badFmtUri },
      options: { tabSize: 2, insertSpaces: true },
    })) as unknown[];
    assert.deepStrictEqual(badEdits, []);

    await client.request("shutdown", null);
    client.notify("exit", null);
    const exitCode = await client.waitForExit();
    assert.strictEqual(exitCode, 0);
    } finally {
      client.dispose();
    }
  });
});
