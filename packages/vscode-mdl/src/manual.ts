import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { ParseCache } from "./cache";
import {
  ManualIndex,
  ManualRef,
  resolveManualTargets,
  validateManualBaseUrl,
} from "./manual-lookup";

let cachedIndex: ManualIndex | undefined;

function loadManualIndex(extensionPath: string): ManualIndex {
  if (cachedIndex) return cachedIndex;
  const indexPath = path.join(extensionPath, "data", "manual-index.json");
  const raw = fs.readFileSync(indexPath, "utf8");
  cachedIndex = JSON.parse(raw) as ManualIndex;
  return cachedIndex;
}

function getBaseUrl(index: ManualIndex): string | undefined {
  const configured = vscode.workspace
    .getConfiguration("mdl")
    .get<string>("manual.baseUrl", index.baseUrl);
  const validated = validateManualBaseUrl(configured);
  if (!validated) {
    void vscode.window.showWarningMessage(
      `Invalid mdl.manual.baseUrl (${configured}); only http:// and https:// URLs are allowed.`
    );
    return undefined;
  }
  return validated;
}

function tokenTextAtCursor(
  document: vscode.TextDocument,
  position: vscode.Position,
  cache: ParseCache
): string {
  const { doc } = cache.get(document);
  const offset = document.offsetAt(position);
  for (const tok of doc.tokens) {
    if (offset >= tok.start && offset <= tok.end && tok.kind !== "whitespace") {
      return tok.text;
    }
  }
  const wordRange = document.getWordRangeAtPosition(position);
  return wordRange ? document.getText(wordRange) : "";
}

async function openRef(baseUrl: string, ref: ManualRef): Promise<void> {
  const uri = vscode.Uri.parse(`${baseUrl}${ref.url}`);
  await vscode.env.openExternal(uri);
}

export function registerManualCommands(
  context: vscode.ExtensionContext,
  cache: ParseCache
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("mdl.openManual", async () => {
      const index = loadManualIndex(context.extensionPath);
      const baseUrl = getBaseUrl(index);
      if (!baseUrl) return;
      await vscode.env.openExternal(vscode.Uri.parse(baseUrl));
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("mdl.lookUpInManual", async () => {
      const index = loadManualIndex(context.extensionPath);
      const baseUrl = getBaseUrl(index);
      if (!baseUrl) return;
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        await vscode.env.openExternal(
          vscode.Uri.parse(`${baseUrl}appendix-8-name-index/`)
        );
        return;
      }

      const selected = editor.document.getText(editor.selection);
      const query =
        selected.trim().length > 0
          ? selected
          : tokenTextAtCursor(editor.document, editor.selection.active, cache);

      const resolved = resolveManualTargets(query, index);
      if (resolved.primary.length === 1) {
        await openRef(baseUrl, resolved.primary[0]);
        return;
      }

      const allRefs = [...resolved.primary, ...resolved.secondary];
      if (allRefs.length === 0) {
        await vscode.env.openExternal(
          vscode.Uri.parse(`${baseUrl}appendix-8-name-index/`)
        );
        return;
      }

      if (allRefs.length === 1) {
        await openRef(baseUrl, allRefs[0]);
        return;
      }

      const picks = allRefs.map((r, i) => ({
        label: `${resolved.key ?? query} — §${r.section}`,
        description: i < resolved.primary.length ? "Primary" : "Secondary",
        ref: r,
      }));
      const picked = await vscode.window.showQuickPick(picks, {
        placeHolder: `Select MDL Manual section for ${resolved.key ?? query}`,
      });
      if (picked) {
        await openRef(baseUrl, picked.ref);
      }
    })
  );
}
