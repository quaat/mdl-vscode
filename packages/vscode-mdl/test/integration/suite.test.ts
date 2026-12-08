import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { MdlDebugConfigurationProvider } from "../../src/runtime/debug";

describe("MDL VS Code Extension Integration Suite", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-vscode-int-"));

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("detects .mdl, .mud, and extension-less #lang mdl files without modifying #lang racket", async () => {
    const mdlFile = path.join(tmpDir, "test.mdl");
    const mudFile = path.join(tmpDir, "test.mud");
    const langFile = path.join(tmpDir, "noext");
    const rktPlain = path.join(tmpDir, "other-lang");
    fs.writeFileSync(mdlFile, "<+ 1 2>\n", "utf8");
    fs.writeFileSync(mudFile, "<+ 3 4>\n", "utf8");
    fs.writeFileSync(langFile, "#lang mdl\n<+ 5 6>\n", "utf8");
    fs.writeFileSync(rktPlain, "#lang racket\n(+ 1 2)\n", "utf8");

    const doc1 = await vscode.workspace.openTextDocument(mdlFile);
    const doc2 = await vscode.workspace.openTextDocument(mudFile);
    const doc3 = await vscode.workspace.openTextDocument(langFile);
    const doc4 = await vscode.workspace.openTextDocument(rktPlain);
    // Allow async language detection to settle
    await new Promise((r) => setTimeout(r, 200));

    assert.strictEqual(doc1.languageId, "mdl");
    assert.strictEqual(doc2.languageId, "mdl");
    assert.strictEqual(doc3.languageId, "mdl");
    assert.notStrictEqual(doc4.languageId, "mdl");
  });

  it("registers MDL commands", async () => {
    const cmds = await vscode.commands.getCommands(true);
    assert.ok(cmds.includes("mdl.toggleObjectComment"));
    assert.ok(cmds.includes("mdl.openManual"));
    assert.ok(cmds.includes("mdl.lookUpInManual"));
    assert.ok(cmds.includes("mdl.checkRuntime"));
    assert.ok(cmds.includes("mdl.runCurrentFile"));
    assert.ok(cmds.includes("mdl.runProject"));
    assert.ok(cmds.includes("mdl.stopExecution"));
    assert.ok(cmds.includes("mdl.createProject"));
  });

  it("provides folding ranges for containers, strings, and comments", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "mdl",
      content: '<DEFINE FOO ()\n  "line1\nline2"\n  ; c1\n  ; c2\n  1>\n',
    });
    const ranges = await vscode.commands.executeCommand<vscode.FoldingRange[]>(
      "vscode.executeFoldingRangeProvider",
      doc.uri
    );
    assert.ok(ranges && ranges.length >= 3);
  });

  it("toggles object comments symmetrically (including strings), supports undo, and refuses incomplete objects", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "mdl",
      content: '<DEFINE FOO ()\n  1>\n"doc"\n',
    });
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(0, 0, 0, 0);

    await vscode.commands.executeCommand("mdl.toggleObjectComment");
    assert.strictEqual(doc.getText(), ';<DEFINE FOO ()\n  1>\n"doc"\n');

    await vscode.commands.executeCommand("mdl.toggleObjectComment");
    assert.strictEqual(doc.getText(), '<DEFINE FOO ()\n  1>\n"doc"\n');

    // Undo after commenting
    await vscode.commands.executeCommand("mdl.toggleObjectComment");
    await vscode.commands.executeCommand("undo");
    assert.strictEqual(doc.getText(), '<DEFINE FOO ()\n  1>\n"doc"\n');

    // String object toggles symmetrically
    editor.selection = new vscode.Selection(2, 0, 2, 0);
    await vscode.commands.executeCommand("mdl.toggleObjectComment");
    assert.strictEqual(doc.getText(), '<DEFINE FOO ()\n  1>\n;"doc"\n');
    await vscode.commands.executeCommand("mdl.toggleObjectComment");
    assert.strictEqual(doc.getText(), '<DEFINE FOO ()\n  1>\n"doc"\n');

    // Incomplete object refusal
    const badDoc = await vscode.workspace.openTextDocument({
      language: "mdl",
      content: "<DEFINE UNCLOSED ()\n",
    });
    const badEditor = await vscode.window.showTextDocument(badDoc);
    badEditor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand("mdl.toggleObjectComment");
    assert.strictEqual(badDoc.getText(), "<DEFINE UNCLOSED ()\n");
  });

  it("jumps to matching bracket skipping !\\(", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "mdl",
      content: "(A !\\( B)\n",
    });
    const editor = await vscode.window.showTextDocument(doc);
    for (let i = 0; i < 50; i++) {
      editor.selection = new vscode.Selection(0, 0, 0, 0);
      await vscode.commands.executeCommand("editor.action.jumpToBracket");
      if (editor.selection.active.character !== 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.strictEqual(editor.selection.active.line, 0);
    assert.strictEqual(editor.selection.active.character, 8);

    // Also verify jumping back from the closing ')' skips '!\('
    await vscode.commands.executeCommand("editor.action.jumpToBracket");
    assert.strictEqual(editor.selection.active.line, 0);
    assert.strictEqual(editor.selection.active.character, 0);
  });

  it("formats on-type indentation and preserves multi-line string contents", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "mdl",
      content: '<DEFINE FOO ()\n"hello\nworld">\n',
    });
    const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatOnTypeProvider",
      doc.uri,
      new vscode.Position(1, 0),
      "\n",
      { tabSize: 2, insertSpaces: true }
    );
    assert.ok(edits && edits.length === 1);
    assert.strictEqual(edits[0].newText, " ");

    const strEdits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatOnTypeProvider",
      doc.uri,
      new vscode.Position(2, 0),
      "\n",
      { tabSize: 2, insertSpaces: true }
    );
    assert.strictEqual(strEdits?.length ?? 0, 0);

    // Must not alter indentation inside multiline comments or after escaped line breaks
    const commentDoc = await vscode.workspace.openTextDocument({
      language: "mdl",
      content: '<DEFINE BAR ()\n;<LIST\n1>\nA\\\n  B>\n',
    });
    const commentEdits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatOnTypeProvider",
      commentDoc.uri,
      new vscode.Position(2, 0),
      "\n",
      { tabSize: 2, insertSpaces: true }
    );
    assert.strictEqual(commentEdits?.length ?? 0, 0);
    const escEdits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatOnTypeProvider",
      commentDoc.uri,
      new vscode.Position(4, 0),
      "\n",
      { tabSize: 2, insertSpaces: true }
    );
    assert.strictEqual(escEdits?.length ?? 0, 0);

    // Must not alter indentation at EOF right after an unterminated string literal
    const eofStrDoc = await vscode.workspace.openTextDocument({
      language: "mdl",
      content: '<LIST "text\n',
    });
    const eofStrEdits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatOnTypeProvider",
      eofStrDoc.uri,
      new vscode.Position(1, 0),
      "\n",
      { tabSize: 2, insertSpaces: true }
    );
    assert.strictEqual(eofStrEdits?.length ?? 0, 0);
  });

  it("provides LSP hover, completion (preserving . prefix), signature help, navigation, semantic tokens, and CLI diagnostic parity", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "mdl",
      content: "<DEFINE ADD1 (X) #DECL ((X) FIX) <+ .X 1>>\n<ADD1 2>\n<NTH>\n",
    });
    await vscode.window.showTextDocument(doc);

    // Wait up to 4s for LSP server startup + initial diagnostics
    let diags: vscode.Diagnostic[] = [];
    for (let i = 0; i < 40; i++) {
      diags = vscode.languages.getDiagnostics(doc.uri);
      if (diags.some((d) => d.code === "MDL-SEM-004")) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(diags.some((d) => d.code === "MDL-SEM-004"));

    // Verify LSP diagnostic parity with @mdl-tools/analysis
    const { analyzeDocument, DEFAULT_ANALYSIS_CONFIG } = await import("@mdl-tools/analysis");
    const expected = analyzeDocument(doc.getText(), DEFAULT_ANALYSIS_CONFIG);
    assert.strictEqual(diags.length, expected.diagnostics.length);
    assert.strictEqual(diags[0].code, expected.diagnostics[0].code);

    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      doc.uri,
      new vscode.Position(0, 2)
    );
    assert.ok(hovers && hovers.length >= 1);

    const comps = await vscode.commands.executeCommand<vscode.CompletionList>(
      "vscode.executeCompletionItemProvider",
      doc.uri,
      new vscode.Position(0, 37)
    );
    assert.ok(comps && comps.items.some((i) => i.label === "X"));

    const sigs = await vscode.commands.executeCommand<vscode.SignatureHelp>(
      "vscode.executeSignatureHelpProvider",
      doc.uri,
      new vscode.Position(0, 37)
    );
    assert.ok(sigs && sigs.signatures.length >= 1);

    const defs = await vscode.commands.executeCommand<vscode.Location[]>(
      "vscode.executeDefinitionProvider",
      doc.uri,
      new vscode.Position(1, 2)
    );
    assert.ok(defs && defs.length === 1);
    assert.strictEqual(defs[0].range.start.line, 0);

    const refs = await vscode.commands.executeCommand<vscode.Location[]>(
      "vscode.executeReferenceProvider",
      doc.uri,
      new vscode.Position(1, 2)
    );
    assert.ok(refs && refs.length >= 2);

    const syms = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
      "vscode.executeDocumentSymbolProvider",
      doc.uri
    );
    assert.ok(syms && syms.some((s) => s.name === "ADD1"));

    const semTokens = await vscode.commands.executeCommand<vscode.SemanticTokens>(
      "vscode.provideDocumentSemanticTokens",
      doc.uri
    );
    assert.ok(semTokens && semTokens.data.length > 0);

    // Formatting provider via LSP (M4)
    const unformattedDoc = await vscode.workspace.openTextDocument({
      language: "mdl",
      content: "<DEFINE FMT-TEST (X)\n<+ .X 1>>\n",
    });
    await vscode.window.showTextDocument(unformattedDoc);
    const fmtEdits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatDocumentProvider",
      unformattedDoc.uri,
      { tabSize: 2, insertSpaces: true }
    );
    assert.ok(fmtEdits && fmtEdits.length === 1);
    assert.strictEqual(fmtEdits[0].newText, "  ");

    const rangeEdits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatRangeProvider",
      unformattedDoc.uri,
      new vscode.Range(1, 0, 1, 9),
      { tabSize: 2, insertSpaces: true }
    );
    assert.ok(rangeEdits && rangeEdits.length === 1);
    assert.strictEqual(rangeEdits[0].newText, "  ");

    // Formatting abstains on broken MDL
    const brokenDoc = await vscode.workspace.openTextDocument({
      language: "mdl",
      content: "<DEFINE BROKEN (X)\n",
    });
    await vscode.window.showTextDocument(brokenDoc);
    const brokenEdits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatDocumentProvider",
      brokenDoc.uri,
      { tabSize: 2, insertSpaces: true }
    );
    assert.ok(!brokenEdits || brokenEdits.length === 0);
  });

  it("defers mdl task provider so folderOpen automatic tasks cannot run", async () => {
    const mdlTasks = await vscode.tasks.fetchTasks({ type: "mdl" });
    assert.strictEqual(mdlTasks.length, 0, "Expected zero contributed mdl tasks");
  });

  it("executes real MDL-Racket programs and populates runtime diagnostics via public commands", async function () {
    this.timeout(30_000);
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { execFileSync } = await import("node:child_process");

    const requireRacket = process.env.MDL_REQUIRE_RACKET === "1";
    const mdlRacketDir =
      process.env.MDL_RACKET_DIR?.trim() ||
      path.resolve(__dirname, "../../../../../.cache/corpora/mdl_racket");
    if (!fs.existsSync(mdlRacketDir)) {
      if (requireRacket) throw new Error(`Missing pinned mdl_racket at ${mdlRacketDir}`);
      this.skip();
      return;
    }
    try {
      execFileSync("racket", ["--version"], { stdio: "ignore" });
    } catch {
      if (requireRacket) throw new Error("MDL_REQUIRE_RACKET=1 is set but racket is not installed");
      this.skip();
      return;
    }

    const cfg = vscode.workspace.getConfiguration("mdl");
    await cfg.update("runtime.mdlRacketPath", mdlRacketDir, vscode.ConfigurationTarget.Global);
    try {
      const probeRes = await vscode.commands.executeCommand<{ ok: boolean; message: string }>(
        "mdl.checkRuntime"
      );
      assert.ok(probeRes && probeRes.ok, `mdl.checkRuntime failed: ${probeRes?.message}`);

      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mdl-ext-real-"));
      try {
        // 1. #lang mdl execution
        const helloPath = path.join(tmp, "hello.mdl");
        fs.writeFileSync(helloPath, '#lang mdl\n<PRINC "EXT-HELLO">\n<CRLF>\n', "utf8");
        const helloDoc = await vscode.workspace.openTextDocument(helloPath);
        await vscode.window.showTextDocument(helloDoc);
        const r1 = await vscode.commands.executeCommand<{ status: string; stdout: string }>(
          "mdl.runCurrentFile"
        );
        assert.ok(r1 && r1.status === "success", `Expected success, got ${r1?.status}`);
        assert.strictEqual(r1.stdout.trim(), "EXT-HELLO");

        // 2. Historical .mud FLOAD execution
        fs.writeFileSync(path.join(tmp, "lib.mud"), "<DEFINE INC1 (N) <+ .N 1>>\n", "utf8");
        const mudPath = path.join(tmp, "main.mud");
        fs.writeFileSync(mudPath, '<FLOAD "lib.mud">\n<PRIN1 <INC1 41>>\n<CRLF>\n', "utf8");
        const mudDoc = await vscode.workspace.openTextDocument(mudPath);
        await vscode.window.showTextDocument(mudDoc);
        const r2 = await vscode.commands.executeCommand<{ status: string; stdout: string }>(
          "mdl.runCurrentFile"
        );
        assert.ok(r2 && r2.status === "success", `Expected FLOAD success, got ${r2?.status}`);
        assert.strictEqual(r2.stdout.trim(), "42");

        // 3. Failing program produces mdl-runtime diagnostics
        const failPath = path.join(tmp, "fail.mdl");
        fs.writeFileSync(failPath, "#lang mdl\n<DEFINE B () </ 1 0>>\n<B>\n", "utf8");
        const failDoc = await vscode.workspace.openTextDocument(failPath);
        await vscode.window.showTextDocument(failDoc);
        const r3 = await vscode.commands.executeCommand<{ status: string; diagnostics: unknown[] }>(
          "mdl.runCurrentFile"
        );
        assert.ok(r3 && r3.status === "runtime-failure");
        const rtDiags = vscode.languages
          .getDiagnostics(failDoc.uri)
          .filter((d) => d.source === "mdl-runtime");
        assert.ok(rtDiags.length >= 1, "Expected mdl-runtime diagnostic on failing MDL file");

        // 4. Project execution (mdl.runProject) if workspace folder is present
        const wsFolder = vscode.workspace.workspaceFolders?.[0];
        if (wsFolder && wsFolder.uri.scheme === "file") {
          const projJsonPath = path.join(wsFolder.uri.fsPath, "mdl.project.json");
          const projEntryPath = path.join(wsFolder.uri.fsPath, "__test_proj_entry.mdl");
          const hadProjJson = fs.existsSync(projJsonPath);
          const prevProjJson = hadProjJson ? fs.readFileSync(projJsonPath, "utf8") : undefined;
          try {
            fs.writeFileSync(
              projEntryPath,
              '#lang mdl\n<PRINC "EXT-PROJECT">\n<CRLF>\n',
              "utf8"
            );
            fs.writeFileSync(
              projJsonPath,
              JSON.stringify({ execution: { entryPoint: "__test_proj_entry.mdl" } }),
              "utf8"
            );
            const projRes = await vscode.commands.executeCommand<{ status: string; stdout: string }>(
              "mdl.runProject"
            );
            assert.ok(projRes && projRes.status === "success", `Expected mdl.runProject success, got ${projRes?.status}`);
            assert.strictEqual(projRes.stdout.trim(), "EXT-PROJECT");

            // 5. Newer successful run clears prior runtime diagnostics on the same file
            fs.writeFileSync(failPath, '#lang mdl\n<PRINC "FIXED">\n<CRLF>\n', "utf8");
            const fixedDoc = await vscode.workspace.openTextDocument(failPath);
            await vscode.window.showTextDocument(fixedDoc);
            const rFixed = await vscode.commands.executeCommand<{ status: string }>("mdl.runCurrentFile");
            assert.ok(rFixed && rFixed.status === "success");
            const clearedDiags = vscode.languages
              .getDiagnostics(fixedDoc.uri)
              .filter((d) => d.source === "mdl-runtime");
            assert.strictEqual(clearedDiags.length, 0, "Expected successful run to clear prior mdl-runtime diagnostics");

            // 6. Invalid mdl.project.json prevents execution in BOTH mdl.runCurrentFile and mdl.runProject
            fs.writeFileSync(
              projJsonPath,
              JSON.stringify({ execution: { entryPoint: "__test_proj_entry.mdl", env: { PATH: "/tmp/pwn" } } }),
              "utf8"
            );
            const entryDoc = await vscode.workspace.openTextDocument(projEntryPath);
            await vscode.window.showTextDocument(entryDoc);
            const refusedCurrent = await vscode.commands.executeCommand("mdl.runCurrentFile");
            assert.strictEqual(refusedCurrent, undefined, "Expected invalid mdl.project.json to refuse mdl.runCurrentFile");
            const refusedProject = await vscode.commands.executeCommand("mdl.runProject");
            assert.strictEqual(refusedProject, undefined, "Expected invalid mdl.project.json to refuse mdl.runProject");
          } finally {
            fs.rmSync(projEntryPath, { force: true });
            if (hadProjJson && prevProjJson !== undefined) {
              fs.writeFileSync(projJsonPath, prevProjJson, "utf8");
            } else {
              fs.rmSync(projJsonPath, { force: true });
            }
          }
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // 7. Terminal object-identity retention across success, runtime failure, launch failure, consecutive runs & manual close,
      // plus M5.2 mdl.runProject dirty-save & changed #lang mdl regression
      const repoRoot = path.resolve(__dirname, "../../../../..");
      const helloEx = path.join(repoRoot, "examples/01-hello-world/src/main.mdl");
      const failEx = path.join(repoRoot, "examples/04-failing-diagnostics/src/runtime_error.mdl");
      const openedTerminals: vscode.Terminal[] = [];
      const runWithTerminalIdentity = async (cmd: string) => {
        const before = new Set(vscode.window.terminals);
        const res = await vscode.commands.executeCommand<{ status: string; stdout: string; exitCode: number | null }>(cmd);
        const created = vscode.window.terminals.filter((t) => !before.has(t));
        assert.strictEqual(created.length, 1, `Expected 1 newly created terminal for ${cmd}`);
        assert.ok(vscode.window.terminals.includes(created[0]), "Terminal must remain registered after completion");
        openedTerminals.push(created[0]);
        return { res, terminal: created[0] };
      };
      try {
        // Success (and consecutive runs create distinct retained terminals)
        const helloExDoc = await vscode.workspace.openTextDocument(helloEx);
        await vscode.window.showTextDocument(helloExDoc);
        const r1 = await runWithTerminalIdentity("mdl.runCurrentFile");
        assert.strictEqual(r1.res?.status, "success");
        assert.ok(r1.res?.stdout.includes("Hello, MDL-Racket!"));
        const r2 = await runWithTerminalIdentity("mdl.runCurrentFile");
        assert.strictEqual(r2.res?.status, "success");
        assert.notStrictEqual(r1.terminal, r2.terminal);

        // Runtime failure
        const failExDoc = await vscode.workspace.openTextDocument(failEx);
        await vscode.window.showTextDocument(failExDoc);
        const rFail = await runWithTerminalIdentity("mdl.runCurrentFile");
        assert.strictEqual(rFail.res?.status, "runtime-failure");
        assert.notStrictEqual(rFail.res?.exitCode, 0);

        // Launch failure (missing/invalid executable)
        await cfg.update("runtime.racketPath", "/nonexistent/mdl-racket-bin", vscode.ConfigurationTarget.Global);
        try {
          const rLaunch = await runWithTerminalIdentity("mdl.runCurrentFile");
          assert.strictEqual(rLaunch.res?.status, "infrastructure-failure");
        } finally {
          await cfg.update("runtime.racketPath", undefined, vscode.ConfigurationTarget.Global);
        }

        // Manual terminal closure
        const closingTerm = r1.terminal;
        closingTerm.dispose();
        await new Promise((r) => setTimeout(r, 100));
        assert.strictEqual(vscode.window.terminals.includes(closingTerm), false);

        // M5.2: mdl.runProject detects changed #lang mdl after saving dirty buffer
        const wsFolder = vscode.workspace.workspaceFolders?.[0];
        if (wsFolder) {
          const projJsonPath = path.join(wsFolder.uri.fsPath, "mdl.project.json");
          const entryRel = "m52_lang_change.mdl";
          const entryAbs = path.join(wsFolder.uri.fsPath, entryRel);
          const hadProj = fs.existsSync(projJsonPath);
          const prevProj = hadProj ? fs.readFileSync(projJsonPath, "utf8") : undefined;
          try {
            fs.writeFileSync(entryAbs, '<PRINC "M52-LANG-CHANGED">\n<CRLF>\n', "utf8");
            fs.writeFileSync(projJsonPath, JSON.stringify({ execution: { entryPoint: entryRel } }), "utf8");
            const entryDoc = await vscode.workspace.openTextDocument(entryAbs);
            const entryEd = await vscode.window.showTextDocument(entryDoc);
            await entryEd.edit((eb) => eb.insert(new vscode.Position(0, 0), "#lang mdl\n"));
            assert.strictEqual(entryDoc.isDirty, true);
            // Save directly (simulating Save and Run agreement) and verify mdl.runProject uses updated #lang mdl
            await entryDoc.save();
            const rProj = await runWithTerminalIdentity("mdl.runProject");
            assert.strictEqual(rProj.res?.status, "success");
            assert.ok(rProj.res?.stdout.includes("M52-LANG-CHANGED"));
          } finally {
            fs.rmSync(entryAbs, { force: true });
            if (hadProj && prevProj !== undefined) fs.writeFileSync(projJsonPath, prevProj, "utf8");
            else fs.rmSync(projJsonPath, { force: true });
          }
        }
      } finally {
        for (const t of openedTerminals) {
          t.dispose();
        }
      }

      // 8. M6A Interactive Listener registration & end-to-end evaluation (when listenerSupported)
      const allCommands = await vscode.commands.getCommands(true);
      for (const cmd of [
        "mdl.startListener",
        "mdl.showListener",
        "mdl.evaluateSelection",
        "mdl.evaluateCurrentForm",
        "mdl.loadFileIntoListener",
        "mdl.interruptEvaluation",
        "mdl.resetListener",
        "mdl.stopListener",
      ]) {
        assert.ok(allCommands.includes(cmd), `Expected command '${cmd}' to be registered`);
      }

      const listenerProbe = await vscode.commands.executeCommand<{
        capabilities?: { listenerSupported?: boolean };
      }>("mdl.checkRuntime");
      const requireListener = process.env.MDL_REQUIRE_LISTENER === "1";
      if (requireListener && !listenerProbe?.capabilities?.listenerSupported) {
        assert.fail("MDL_REQUIRE_LISTENER=1 is set but probeRuntime reported listenerSupported !== true");
      }
      if (listenerProbe?.capabilities?.listenerSupported) {
        const wsFolder = vscode.workspace.workspaceFolders?.[0];
        if (wsFolder) {
          const mudFile = path.join(wsFolder.uri.fsPath, "__test_listener.mud");
          fs.writeFileSync(mudFile, "<SETG LIS-VAL 40>\n<+ ,LIS-VAL 2>\n", "utf8");
          try {
            const startRes = await vscode.commands.executeCommand<{ started: boolean }>("mdl.startListener");
            assert.strictEqual(startRes?.started, true);

            const lDoc = await vscode.workspace.openTextDocument(mudFile);
            const lEd = await vscode.window.showTextDocument(lDoc);
            lEd.selection = new vscode.Selection(0, 0, 0, 16);
            const selRes = await vscode.commands.executeCommand<{ status: string; results: Array<{ value: string }> }>(
              "mdl.evaluateSelection"
            );
            assert.strictEqual(selRes?.status, "ok");

            lEd.selection = new vscode.Selection(1, 2, 1, 2);
            const formRes = await vscode.commands.executeCommand<{ status: string; results: Array<{ value: string }> }>(
              "mdl.evaluateCurrentForm"
            );
            assert.strictEqual(formRes?.status, "ok");
            assert.strictEqual(formRes?.results[0]?.value, "42");

            // Reset clears prior globals and rebinds terminal callbacks to the new session
            const resetRes = await vscode.commands.executeCommand<{ reset: boolean }>("mdl.resetListener");
            assert.strictEqual(resetRes?.reset, true);
            const afterResetTerm = await vscode.commands.executeCommand<{ sent: boolean; transcript: string }>(
              "mdl._testSendListenerInput",
              "<+ 20 22>\r"
            );
            assert.strictEqual(afterResetTerm?.sent, true);
            assert.ok(
              afterResetTerm?.transcript.includes("42"),
              `Expected rebound terminal evaluation after reset, got: ${afterResetTerm?.transcript}`
            );

            // Stop and restart rebinds terminal cleanly
            const stopRes = await vscode.commands.executeCommand<{ stopped: boolean }>("mdl.stopListener");
            assert.strictEqual(stopRes?.stopped, true);
            const restartRes = await vscode.commands.executeCommand<{ started: boolean }>("mdl.startListener");
            assert.strictEqual(restartRes?.started, true);
            const afterRestartTerm = await vscode.commands.executeCommand<{ sent: boolean; transcript: string }>(
              "mdl._testSendListenerInput",
              "<* 6 7>\r"
            );
            assert.strictEqual(afterRestartTerm?.sent, true);
            assert.ok(afterRestartTerm?.transcript.includes("42"));
            await vscode.commands.executeCommand("mdl.stopListener");
          } finally {
            fs.rmSync(mudFile, { force: true });
          }
        }
      }
    } finally {
      await cfg.update("runtime.mdlRacketPath", undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it("launches M6B native MDL debugger via DAP when mdl-racket is configured", async function () {
    this.timeout(45_000);
    const repoRoot = path.resolve(__dirname, "../../../../..");
    const m6bWorktree =
      process.env.MDL_RACKET_DIR ||
      path.resolve(repoRoot, ".cache/corpora/mdl_racket_debugger");
    const hasDebugProto = fs.existsSync(
      path.join(m6bWorktree, "mdl/debug-protocol.rkt")
    );
    if (!hasDebugProto) {
      if (process.env.MDL_REQUIRE_DEBUGGER === "1") {
        assert.fail(`MDL_REQUIRE_DEBUGGER=1 but mdl/debug-protocol.rkt not found at ${m6bWorktree}`);
      }
      this.skip();
      return;
    }

    const cfg = vscode.workspace.getConfiguration("mdl");
    await cfg.update("runtime.mdlRacketPath", m6bWorktree, vscode.ConfigurationTarget.Global);

    const exDir = path.join(repoRoot, "examples/07-debugger");
    const recPath = path.join(exDir, "rec.mdl");
    let trackerDisp: vscode.Disposable | undefined;
    let termDisp: vscode.Disposable | undefined;
    let stoppedTimer: ReturnType<typeof setTimeout> | undefined;
    let termTimer: ReturnType<typeof setTimeout> | undefined;
    let activeSession: vscode.DebugSession | undefined;
    try {
      const recDoc = await vscode.workspace.openTextDocument(recPath);
      await vscode.window.showTextDocument(recDoc);

      let stoppedObserved = false;
      let terminated = false;

      const stoppedPromise = new Promise<void>((resolve, reject) => {
        stoppedTimer = setTimeout(
          () => reject(new Error("Timed out waiting for DAP stopped event")),
          25_000
        );
        trackerDisp = vscode.debug.registerDebugAdapterTrackerFactory("mdl", {
          createDebugAdapterTracker(session) {
            activeSession = session;
            return {
              onDidSendMessage(msg: { type?: string; event?: string; body?: { reason?: string } }) {
                if (msg.type === "event" && msg.event === "stopped" && !stoppedObserved) {
                  stoppedObserved = true;
                  if (stoppedTimer) clearTimeout(stoppedTimer);
                  resolve();
                }
              },
            };
          },
        });
      });

      const termPromise = new Promise<void>((resolve, reject) => {
        termTimer = setTimeout(
          () => reject(new Error("Timed out waiting for debug session termination")),
          25_000
        );
        termDisp = vscode.debug.onDidTerminateDebugSession((s) => {
          if (s.type === "mdl") {
            terminated = true;
            if (termTimer) clearTimeout(termTimer);
            termDisp?.dispose();
            resolve();
          }
        });
      });

      const started = await vscode.debug.startDebugging(
        vscode.workspace.workspaceFolders?.[0],
        {
          type: "mdl",
          request: "launch",
          name: "Integration Debug Test",
          program: recPath,
          rootDir: exDir,
          stopOnEntry: true,
        }
      );
      assert.strictEqual(started, true, "Expected vscode.debug.startDebugging to succeed");

      await stoppedPromise;
      assert.ok(activeSession, "Expected active MDL debug session");
      const stack = await activeSession!.customRequest("stackTrace", { threadId: 1 });
      assert.ok(Array.isArray(stack.stackFrames) && stack.stackFrames.length >= 1);
      await activeSession!.customRequest("continue", { threadId: 1 });
      await termPromise;
      assert.strictEqual(terminated, true);
    } finally {
      if (stoppedTimer) clearTimeout(stoppedTimer);
      if (termTimer) clearTimeout(termTimer);
      trackerDisp?.dispose();
      termDisp?.dispose();
      if (activeSession) {
        await vscode.debug.stopDebugging(activeSession).then(undefined, () => undefined);
      }
      await cfg.update("runtime.mdlRacketPath", undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it("D2 & D3: rejects program outside rootDir and ignores MDL_RACKET_DIR env var", async function () {
    this.timeout(20_000);
    const repoRoot = path.resolve(__dirname, "../../../../..");
    const exDir = path.join(repoRoot, "examples/07-debugger");
    const outsideFile = path.join(repoRoot, "examples/01-basics.mdl");
    const recFile = path.join(exDir, "rec.mdl");

    const prevEnv = process.env.MDL_RACKET_DIR;
    const cfg = vscode.workspace.getConfiguration("mdl");
    const provider = new MdlDebugConfigurationProvider();
    const folder = vscode.workspace.workspaceFolders?.[0];
    try {
      // D2: program outside canonical rootDir, non-local scheme, or non-directory rootDir must be rejected
      const outsideRes = await provider.resolveDebugConfigurationWithSubstitutedVariables(
        folder,
        {
          type: "mdl",
          request: "launch",
          name: "Outside Root Test",
          program: outsideFile,
          rootDir: exDir,
        }
      );
      assert.strictEqual(outsideRes, undefined, "Expected program outside rootDir to be rejected");

      const schemeRes = await provider.resolveDebugConfigurationWithSubstitutedVariables(
        folder,
        {
          type: "mdl",
          request: "launch",
          name: "Non-Local Scheme Test",
          program: "untitled:foo.mdl",
          rootDir: exDir,
        }
      );
      assert.strictEqual(schemeRes, undefined, "Expected non-local program scheme to be rejected");

      const fileRootRes = await provider.resolveDebugConfigurationWithSubstitutedVariables(
        folder,
        {
          type: "mdl",
          request: "launch",
          name: "File Root Test",
          program: recFile,
          rootDir: recFile,
        }
      );
      assert.strictEqual(fileRootRes, undefined, "Expected non-directory rootDir to be rejected");

      // D3 & D1: MDL_RACKET_DIR env var must not be injected and extra keys must be stripped
      await cfg.update("runtime.mdlRacketPath", undefined, vscode.ConfigurationTarget.Global);
      process.env.MDL_RACKET_DIR = path.resolve(repoRoot, ".cache/corpora/mdl_racket_debugger");
      const resolved = await provider.resolveDebugConfigurationWithSubstitutedVariables(
        folder,
        {
          type: "mdl",
          request: "launch",
          name: "Env Ignored Test",
          program: recFile,
          rootDir: exDir,
          stopOnEntry: true,
          entryFile: outsideFile,
          evilKey: "injected",
        }
      );
      assert.ok(resolved, "Expected valid local MDL launch configuration to resolve");
      assert.strictEqual(
        resolved?.mdlRacketPath,
        undefined,
        "Expected MDL_RACKET_DIR env var not to be injected into mdlRacketPath"
      );
      assert.strictEqual(
        "entryFile" in (resolved ?? {}),
        false,
        "Expected entryFile to be stripped by allowlist"
      );
      assert.strictEqual(
        "evilKey" in (resolved ?? {}),
        false,
        "Expected unknown keys to be stripped by allowlist"
      );
    } finally {
      if (prevEnv === undefined) {
        delete process.env.MDL_RACKET_DIR;
      } else {
        process.env.MDL_RACKET_DIR = prevEnv;
      }
    }
  });
});
