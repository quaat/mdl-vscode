import * as vscode from "vscode";
import { ParseCache } from "./cache";
import { computeObjectCommentEdits, SelectionSpec } from "./comment-core";

export { computeObjectCommentEdits, SelectionSpec, TextEditSpec, CommentToggleResult } from "./comment-core";

export function registerToggleObjectComment(
  context: vscode.ExtensionContext,
  cache: ParseCache
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("mdl.toggleObjectComment", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      if (editor.document.languageId !== "mdl") {
        void vscode.window.showInformationMessage(
          "Object commenting is only available in MDL files."
        );
        return;
      }

      const { doc, lineIndex } = cache.get(editor.document);
      const sels: SelectionSpec[] = editor.selections.map((s) => ({
        start: editor.document.offsetAt(s.start),
        end: editor.document.offsetAt(s.end),
        startLine: s.start.line,
        endLine: s.end.line,
        endCharacter: s.end.character,
      }));

      const result = computeObjectCommentEdits(
        doc,
        lineIndex,
        sels,
        editor.document.languageId
      );
      if (result.errorMessage) {
        void vscode.window.showWarningMessage(result.errorMessage);
        return;
      }
      if (result.infoMessage) {
        void vscode.window.showInformationMessage(result.infoMessage);
        return;
      }
      if (result.edits.length === 0) return;

      await editor.edit((editBuilder) => {
        for (const e of result.edits) {
          const startPos = editor.document.positionAt(e.start);
          const endPos = editor.document.positionAt(e.end);
          if (e.start === e.end) {
            editBuilder.insert(startPos, e.newText);
          } else {
            editBuilder.replace(new vscode.Range(startPos, endPos), e.newText);
          }
        }
      });
    })
  );
}
