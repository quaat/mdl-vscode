import * as vscode from "vscode";
import { getCompletions, getHover, getSignatureHelp } from "@mdl-tools/analysis";
import { AnalysisManager } from "./analysisManager";

export class MdlHoverProvider implements vscode.HoverProvider {
  constructor(private readonly manager: AnalysisManager) {}

  provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken
  ): vscode.Hover | undefined {
    if (token.isCancellationRequested) return undefined;
    const analysis = this.manager.getAnalysis(document);
    if (token.isCancellationRequested) return undefined;

    const info = getHover(analysis, document.offsetAt(position), this.manager.getRegistry());
    if (!info) return undefined;

    const md = new vscode.MarkdownString(info.markdown);
    md.isTrusted = false;
    return new vscode.Hover(
      md,
      new vscode.Range(document.positionAt(info.start), document.positionAt(info.end))
    );
  }
}

export class MdlCompletionProvider implements vscode.CompletionItemProvider {
  constructor(private readonly manager: AnalysisManager) {}

  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken
  ): vscode.CompletionItem[] {
    if (token.isCancellationRequested) return [];
    const analysis = this.manager.getAnalysis(document);
    if (token.isCancellationRequested) return [];

    const items = getCompletions(analysis, document.offsetAt(position), this.manager.getRegistry());
    return items.map((c) => {
      const kindMap: Record<string, vscode.CompletionItemKind> = {
        function: vscode.CompletionItemKind.Function,
        keyword: vscode.CompletionItemKind.Keyword,
        variable: vscode.CompletionItemKind.Variable,
        type: vscode.CompletionItemKind.TypeParameter,
        modifier: vscode.CompletionItemKind.Keyword,
      };
      const item = new vscode.CompletionItem(c.label, kindMap[c.kind] ?? vscode.CompletionItemKind.Text);
      if (c.detail) item.detail = c.detail;
      if (c.documentation) item.documentation = c.documentation;
      return item;
    });
  }
}

export class MdlSignatureHelpProvider implements vscode.SignatureHelpProvider {
  constructor(private readonly manager: AnalysisManager) {}

  provideSignatureHelp(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken
  ): vscode.SignatureHelp | undefined {
    if (token.isCancellationRequested) return undefined;
    const analysis = this.manager.getAnalysis(document);
    if (token.isCancellationRequested) return undefined;

    const info = getSignatureHelp(analysis, document.offsetAt(position), this.manager.getRegistry());
    if (!info) return undefined;

    const sig = new vscode.SignatureInformation(info.label, info.documentation);
    sig.parameters = info.parameters.map((p) => new vscode.ParameterInformation(p.label));

    const help = new vscode.SignatureHelp();
    help.signatures = [sig];
    help.activeSignature = 0;
    help.activeParameter = info.activeParameter;
    return help;
  }
}
