import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

export async function run(): Promise<void> {
  const expectedVersion = process.env.MDL_EXPECTED_VERSION;
  const expectedExtDir = process.env.MDL_EXPECTED_EXT_DIR;
  assert.ok(expectedVersion, "MDL_EXPECTED_VERSION must be set");
  assert.ok(expectedExtDir, "MDL_EXPECTED_EXT_DIR must be set");

  const ext = vscode.extensions.getExtension("quaat.mdl-language");
  assert.ok(ext, "Expected quaat.mdl-language extension to be installed from VSIX");
  assert.strictEqual(
    (ext.packageJSON as { version?: string }).version,
    expectedVersion,
    "Installed VSIX version mismatch"
  );

  const realExtPath = fs.realpathSync(ext.extensionPath);
  const realExpectedDir = fs.realpathSync(expectedExtDir);
  assert.ok(
    realExtPath.startsWith(realExpectedDir + path.sep),
    `Expected extension to load from isolated dir ${realExpectedDir}, got ${realExtPath}`
  );

  await ext.activate();

  // Verify bundled runtime & data assets inside installed VSIX
  for (const rel of [
    "dist/extension.js",
    "dist/server.js",
    "data/manual-index.json",
    "schemas/mdl.project.schema.json",
    "syntaxes/mdl.tmLanguage.json",
  ]) {
    const full = path.join(ext.extensionPath, rel);
    assert.ok(fs.existsSync(full), `Missing bundled VSIX asset: ${rel}`);
  }
  const manualIndex = JSON.parse(
    fs.readFileSync(path.join(ext.extensionPath, "data", "manual-index.json"), "utf8")
  ) as { entries?: Record<string, unknown> };
  assert.ok(
    manualIndex.entries && Object.keys(manualIndex.entries).length >= 200,
    "Expected bundled manual-index.json entries"
  );

  // Verify manual & formatter commands registered
  const cmds = await vscode.commands.getCommands(true);
  assert.ok(cmds.includes("mdl.openManual"));
  assert.ok(cmds.includes("mdl.toggleObjectComment"));
  assert.ok(cmds.includes("mdl.checkRuntime"));
  assert.ok(cmds.includes("mdl.runCurrentFile"));
  assert.ok(cmds.includes("mdl.runProject"));
  assert.ok(cmds.includes("mdl.stopExecution"));
  assert.ok(cmds.includes("mdl.createProject"));

  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, "Expected workspace folder");

  // 1. LSP diagnostics, hover, completion, navigation
  const mainDoc = await vscode.workspace.openTextDocument(
    path.join(folder.uri.fsPath, "main.mdl")
  );
  assert.strictEqual(mainDoc.languageId, "mdl");
  await vscode.window.showTextDocument(mainDoc);

  let diags: vscode.Diagnostic[] = [];
  for (let i = 0; i < 60; i++) {
    diags = vscode.languages.getDiagnostics(mainDoc.uri);
    if (diags.some((d) => d.code === "MDL-SEM-004")) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(diags.some((d) => d.code === "MDL-SEM-004"), "Expected LSP MDL-SEM-004 diagnostic");

  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    mainDoc.uri,
    new vscode.Position(0, 2)
  );
  assert.ok(hovers && hovers.length >= 1, "Expected hover from bundled LSP");

  const comps = await vscode.commands.executeCommand<vscode.CompletionList>(
    "vscode.executeCompletionItemProvider",
    mainDoc.uri,
    new vscode.Position(0, 37)
  );
  assert.ok(comps && comps.items.some((i) => i.label === "X"), "Expected local completion");

  const defs = await vscode.commands.executeCommand<vscode.Location[]>(
    "vscode.executeDefinitionProvider",
    mainDoc.uri,
    new vscode.Position(1, 2)
  );
  assert.ok(defs && defs.length === 1 && defs[0].range.start.line === 0, "Expected definition");

  const refs = await vscode.commands.executeCommand<vscode.Location[]>(
    "vscode.executeReferenceProvider",
    mainDoc.uri,
    new vscode.Position(1, 2)
  );
  assert.ok(refs && refs.length >= 2, "Expected references");

  // 2. Formatting via bundled LSP
  const fmtDoc = await vscode.workspace.openTextDocument({
    language: "mdl",
    content: "<DEFINE FMT (X)\n<+ .X 1>>\n",
  });
  await vscode.window.showTextDocument(fmtDoc);
  const fmtEdits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
    "vscode.executeFormatDocumentProvider",
    fmtDoc.uri,
    { tabSize: 2, insertSpaces: true }
  );
  assert.ok(
    fmtEdits &&
      fmtEdits.length === 1 &&
      fmtEdits[0].range.start.line === 1 &&
      fmtEdits[0].range.start.character === 0 &&
      fmtEdits[0].range.end.line === 1 &&
      fmtEdits[0].range.end.character === 0 &&
      fmtEdits[0].newText === "  ",
    "Expected formatting edit at line 1 col 0 inserting 2 spaces"
  );

  // 3. Object-aware commenting
  const commentEditor = await vscode.window.showTextDocument(fmtDoc);
  commentEditor.selection = new vscode.Selection(0, 0, 0, 0);
  await vscode.commands.executeCommand("mdl.toggleObjectComment");
  assert.ok(fmtDoc.getText().startsWith(";<DEFINE"));
  await vscode.commands.executeCommand("mdl.toggleObjectComment");
  assert.ok(fmtDoc.getText().startsWith("<DEFINE"));

  // 4. Escaped-bracket grammar & language-configuration behavior
  const bracketDoc = await vscode.workspace.openTextDocument({
    language: "mdl",
    content: "(A !\\( B)\n",
  });
  const bracketEditor = await vscode.window.showTextDocument(bracketDoc);
  for (let i = 0; i < 50; i++) {
    bracketEditor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand("editor.action.jumpToBracket");
    if (bracketEditor.selection.active.character !== 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.strictEqual(bracketEditor.selection.active.line, 0);
  assert.strictEqual(bracketEditor.selection.active.character, 8);

  // 5. Verify no mdl task provider is registered (folderOpen automatic-task protection)
  const mdlTasks = await vscode.tasks.fetchTasks({ type: "mdl" });
  assert.strictEqual(mdlTasks.length, 0, "Expected zero contributed mdl tasks in packaged VSIX");

  // 6. Real MDL-Racket execution via installed VSIX public commands (fail-closed when MDL_REQUIRE_RACKET=1)
  const requireRacket = process.env.MDL_REQUIRE_RACKET === "1";
  const mdlRacketDir = process.env.MDL_RACKET_DIR;
  let hasRacket = false;
  if (mdlRacketDir && fs.existsSync(mdlRacketDir)) {
    const { execFileSync } = await import("node:child_process");
    try {
      execFileSync("racket", ["--version"], { stdio: "ignore" });
      hasRacket = true;
    } catch {
      hasRacket = false;
    }
  }
  if (requireRacket && !hasRacket) {
    throw new Error("MDL_REQUIRE_RACKET=1 is set but racket or MDL_RACKET_DIR is missing");
  }
  if (hasRacket) {
    const probe = await vscode.commands.executeCommand<{ ok: boolean; message: string }>(
      "mdl.checkRuntime"
    );
    assert.ok(probe && probe.ok, `Packaged VSIX mdl.checkRuntime failed: ${probe?.message}`);

    // #lang mdl execution + terminal object-identity retention
    const langPath = path.join(folder.uri.fsPath, "vsix_hello.mdl");
    fs.writeFileSync(langPath, '#lang mdl\n<PRINC "VSIX-HELLO">\n<CRLF>\n', "utf8");
    const langDoc = await vscode.workspace.openTextDocument(langPath);
    await vscode.window.showTextDocument(langDoc);
    const beforeTermSet = new Set(vscode.window.terminals);
    const langRes = await vscode.commands.executeCommand<{ status: string; stdout: string }>(
      "mdl.runCurrentFile"
    );
    assert.ok(langRes && langRes.status === "success", `Expected #lang mdl success, got ${langRes?.status}`);
    assert.strictEqual(langRes.stdout.trim(), "VSIX-HELLO");
    const langTerms = vscode.window.terminals.filter((t) => !beforeTermSet.has(t));
    assert.strictEqual(langTerms.length, 1, "Expected 1 retained VSIX execution terminal");
    langTerms[0].dispose();

    // Historical .mud FLOAD execution
    fs.writeFileSync(path.join(folder.uri.fsPath, "vsix_lib.mud"), "<DEFINE VSIX-FN (N) <* .N 2>>\n", "utf8");
    const mudPath = path.join(folder.uri.fsPath, "vsix_app.mud");
    fs.writeFileSync(mudPath, '<FLOAD "vsix_lib.mud">\n<PRIN1 <VSIX-FN 21>>\n<CRLF>\n', "utf8");
    const mudDoc = await vscode.workspace.openTextDocument(mudPath);
    await vscode.window.showTextDocument(mudDoc);
    const mudRes = await vscode.commands.executeCommand<{ status: string; stdout: string }>(
      "mdl.runCurrentFile"
    );
    assert.ok(mudRes && mudRes.status === "success", `Expected FLOAD success, got ${mudRes?.status}`);
    assert.strictEqual(mudRes.stdout.trim(), "42");

    // Failing program runtime diagnostics
    const failPath = path.join(folder.uri.fsPath, "vsix_fail.mdl");
    fs.writeFileSync(failPath, "#lang mdl\n<DEFINE B () </ 1 0>>\n<B>\n", "utf8");
    const failDoc = await vscode.workspace.openTextDocument(failPath);
    await vscode.window.showTextDocument(failDoc);
    const failRes = await vscode.commands.executeCommand<{ status: string }>("mdl.runCurrentFile");
    assert.ok(failRes && failRes.status === "runtime-failure");
    const rtDiags = vscode.languages
      .getDiagnostics(failDoc.uri)
      .filter((d) => d.source === "mdl-runtime");
    assert.ok(rtDiags.length >= 1, "Expected mdl-runtime diagnostic in packaged VSIX");

    // Project execution (mdl.runProject)
    fs.writeFileSync(
      path.join(folder.uri.fsPath, "vsix_proj.mdl"),
      '#lang mdl\n<PRINC "VSIX-PROJECT">\n<CRLF>\n',
      "utf8"
    );
    fs.writeFileSync(
      path.join(folder.uri.fsPath, "mdl.project.json"),
      JSON.stringify({ execution: { entryPoint: "vsix_proj.mdl" } }),
      "utf8"
    );
    const projRes = await vscode.commands.executeCommand<{ status: string; stdout: string }>(
      "mdl.runProject"
    );
    assert.ok(projRes && projRes.status === "success", `Expected VSIX mdl.runProject success, got ${projRes?.status}`);
    assert.strictEqual(projRes.stdout.trim(), "VSIX-PROJECT");

    // Interactive listener in packaged VSIX (when listenerSupported)
    const vsixCmds = await vscode.commands.getCommands(true);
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
      assert.ok(vsixCmds.includes(cmd), `Expected VSIX command '${cmd}'`);
    }
    const caps = (probe as { capabilities?: { listenerSupported?: boolean } }).capabilities;
    const requireListener = process.env.MDL_REQUIRE_LISTENER === "1";
    if (requireListener && !caps?.listenerSupported) {
      assert.fail("MDL_REQUIRE_LISTENER=1 is set in packaged VSIX test but listenerSupported !== true");
    }
    if (caps?.listenerSupported) {
      const lisPath = path.join(folder.uri.fsPath, "vsix_listener.mud");
      fs.writeFileSync(lisPath, "<SETG VSIX-L 20>\n<+ ,VSIX-L 22>\n", "utf8");
      const beforeLisTerms = new Set(vscode.window.terminals);
      const lisStart = await vscode.commands.executeCommand<{ started: boolean }>("mdl.startListener");
      assert.strictEqual(lisStart?.started, true);
      const lisTerm = vscode.window.terminals.find((t) => !beforeLisTerms.has(t));
      assert.ok(lisTerm, "Expected listener terminal to be created by mdl.startListener");

      const lisDoc = await vscode.workspace.openTextDocument(lisPath);
      const lisEd = await vscode.window.showTextDocument(lisDoc);
      lisEd.selection = new vscode.Selection(0, 0, 0, 16);
      const rSel = await vscode.commands.executeCommand<{ status: string }>("mdl.evaluateSelection");
      assert.strictEqual(rSel?.status, "ok");
      lisEd.selection = new vscode.Selection(1, 2, 1, 2);
      const rForm = await vscode.commands.executeCommand<{ status: string; results: Array<{ value: string }> }>(
        "mdl.evaluateCurrentForm"
      );
      assert.strictEqual(rForm?.status, "ok");
      assert.strictEqual(rForm?.results[0]?.value, "42");

      // Interruption + post-interrupt state retention
      const loopExpr = "<REPEAT () <+ 1 1>>";
      const postIntExpr = "<+ ,VSIX-L 1>";
      await lisEd.edit((eb) => {
        eb.replace(
          new vscode.Range(0, 0, lisDoc.lineCount, 0),
          `${loopExpr}\n${postIntExpr}\n`
        );
      });
      lisEd.selection = new vscode.Selection(0, 0, 0, loopExpr.length);
      const loopPromise = vscode.commands.executeCommand<{ status: string }>("mdl.evaluateSelection");
      let interruptedAck = false;
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const intRes = await vscode.commands.executeCommand<{ interrupted: boolean }>(
          "mdl.interruptEvaluation"
        );
        if (intRes?.interrupted) {
          interruptedAck = true;
          break;
        }
      }
      assert.strictEqual(interruptedAck, true, "Expected packaged VSIX listener interrupt acknowledgement");
      const loopRes = await loopPromise;
      assert.strictEqual(loopRes?.status, "interrupted", "Expected interrupted listener outcome");

      lisEd.selection = new vscode.Selection(1, 0, 1, postIntExpr.length);
      const rAfterInt = await vscode.commands.executeCommand<{
        status: string;
        results: Array<{ value: string }>;
      }>("mdl.evaluateSelection");
      assert.strictEqual(rAfterInt?.status, "ok");
      assert.strictEqual(rAfterInt?.results[0]?.value, "21");

      // Request-correlated terminal input handling
      const inputExpr = '<PROG ((B <ISTRING 16>) (N <READSTRING .B ,INCHAN "\\n">)) <SUBSTRUC .B 0 .N>>';
      await lisEd.edit((eb) => {
        eb.replace(new vscode.Range(0, 0, lisDoc.lineCount, 0), `${inputExpr}\n`);
      });
      lisEd.selection = new vscode.Selection(0, 0, 0, inputExpr.length);
      const inputPromise = vscode.commands.executeCommand<{
        status: string;
        results: Array<{ value: string }>;
      }>("mdl.evaluateSelection");
      await new Promise((r) => setTimeout(r, 200));
      lisTerm.sendText("VSIX-IN", true);
      const inputRes = await Promise.race([
        inputPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for packaged VSIX listener input")), 15_000)
        ),
      ]);
      assert.strictEqual(inputRes?.status, "ok");
      assert.strictEqual(inputRes?.results[0]?.value, '"VSIX-IN"');

      const rStop = await vscode.commands.executeCommand<{ stopped: boolean }>("mdl.stopListener");
      assert.strictEqual(rStop?.stopped, true);
      lisTerm.dispose();
    }

    if (process.env.MDL_REQUIRE_DEBUGGER === "1") {
      const dbgSupported = Boolean(
        (caps as { debugSupported?: boolean; listenerCapabilities?: { debugSupported?: boolean } })
          ?.debugSupported ??
          (caps as { listenerCapabilities?: { debugSupported?: boolean } })?.listenerCapabilities
            ?.debugSupported
      );
      assert.ok(
        dbgSupported,
        "MDL_REQUIRE_DEBUGGER=1 in packaged VSIX test but debugSupported !== true"
      );
      const dbgPath = path.join(folder.uri.fsPath, "vsix_debug.mdl");
      fs.writeFileSync(
        dbgPath,
        "#lang mdl\n<DEFINE DBG-FN (N)\n  <+ .N 1>>\n<PRIN1 <DBG-FN 41>>\n<CRLF>\n",
        "utf8"
      );
      const dbgDoc = await vscode.workspace.openTextDocument(dbgPath);
      await vscode.window.showTextDocument(dbgDoc);

      let trackerDisp: vscode.Disposable | undefined;
      let termDisp: vscode.Disposable | undefined;
      let stoppedTimer: ReturnType<typeof setTimeout> | undefined;
      let termTimer: ReturnType<typeof setTimeout> | undefined;
      let activeSession: vscode.DebugSession | undefined;
      try {
        let terminated = false;
        let stopWaiter: { resolve: () => void; reject: (err: Error) => void } | undefined;
        const waitForNextStop = (label: string): Promise<void> =>
          new Promise<void>((resolve, reject) => {
            if (stoppedTimer) clearTimeout(stoppedTimer);
            stoppedTimer = setTimeout(
              () => reject(new Error(`Timed out waiting for packaged VSIX DAP stopped event (${label})`)),
              25_000
            );
            stopWaiter = {
              resolve: () => {
                if (stoppedTimer) clearTimeout(stoppedTimer);
                stoppedTimer = undefined;
                resolve();
              },
              reject,
            };
          });

        const entryStoppedPromise = waitForNextStop("entry");
        trackerDisp = vscode.debug.registerDebugAdapterTrackerFactory("mdl", {
          createDebugAdapterTracker(session) {
            activeSession = session;
            return {
              onDidSendMessage(msg: { type?: string; event?: string }) {
                if (msg.type === "event" && msg.event === "stopped" && stopWaiter) {
                  const w = stopWaiter;
                  stopWaiter = undefined;
                  w.resolve();
                }
              },
            };
          },
        });
        const termPromise = new Promise<void>((resolve, reject) => {
          termTimer = setTimeout(
            () => reject(new Error("Timed out waiting for packaged VSIX debug termination")),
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

        const started = await vscode.debug.startDebugging(folder, {
          type: "mdl",
          request: "launch",
          name: "VSIX Debug Smoke",
          program: dbgPath,
          rootDir: folder.uri.fsPath,
          stopOnEntry: true,
        });
        assert.strictEqual(started, true, "Expected packaged VSIX debug session to start");
        await entryStoppedPromise;
        assert.ok(activeSession, "Expected active packaged VSIX debug session");

        const bpRes = (await activeSession!.customRequest("setBreakpoints", {
          source: { path: dbgPath },
          breakpoints: [{ line: 3 }],
        })) as { breakpoints?: Array<{ verified?: boolean; line?: number }> };
        assert.strictEqual(
          bpRes.breakpoints?.[0]?.verified,
          true,
          "Expected packaged VSIX line breakpoint on line 3 to verify"
        );

        const bpStoppedPromise = waitForNextStop("breakpoint");
        await activeSession!.customRequest("continue", { threadId: 1 });
        await bpStoppedPromise;

        const st = (await activeSession!.customRequest("stackTrace", { threadId: 1 })) as {
          stackFrames: Array<{ id: number; line?: number }>;
        };
        assert.ok(Array.isArray(st.stackFrames) && st.stackFrames.length >= 1);
        assert.strictEqual(st.stackFrames[0].line, 3, "Expected top frame stopped at line 3");

        const sc = (await activeSession!.customRequest("scopes", {
          frameId: st.stackFrames[0].id,
        })) as { scopes: Array<{ name: string; variablesReference: number }> };
        const localsScope = sc.scopes.find((s) => s.name === "Locals");
        assert.ok(localsScope, "Expected Locals scope in packaged VSIX debugger");
        const vars = (await activeSession!.customRequest("variables", {
          variablesReference: localsScope.variablesReference,
        })) as { variables: Array<{ name: string; value: string }> };
        assert.ok(
          vars.variables.some((v) => v.name === "N" && v.value === "41"),
          `Expected local N=41 in packaged VSIX debugger, got: ${JSON.stringify(vars.variables)}`
        );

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
      }
    }
  }

  console.log(
    `[packaged-vsix] PASS: ${ext.id}@${expectedVersion} verified from ${realExtPath}${hasRacket ? " (with real MDL-Racket execution)" : ""}`
  );
}
