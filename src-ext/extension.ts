// VS Code extension host. Registers:
//   - "yamin.editor" custom text editor (opens files with Yamin as the editor)
//   - "yamin.openEditor" command (open current file in Yamin)
//   - "yamin.openBlank" command (open a scratch untitled doc in Yamin)
//
// Uses CustomTextEditorProvider so save / undo / dirty tracking are handled
// by VS Code — we just translate webview "change" messages into WorkspaceEdits
// that replace the whole document. Simple and correct; can be optimized later
// to send diffs instead of full text.

import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";

class YaminEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = "yamin.editor";
  constructor(private readonly context: vscode.ExtensionContext) {}

  public async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken,
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "dist-webview")],
    };
    webviewPanel.webview.html = this.getHtml(webviewPanel.webview);

    let syncing = false;

    const postInit = () => {
      webviewPanel.webview.postMessage({
        type: "init",
        text: document.getText(),
        uri: document.uri.toString(),
        baseDirection: "auto",
      });
    };

    const changeDocSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() !== document.uri.toString()) return;
      if (syncing) return;
      webviewPanel.webview.postMessage({ type: "setText", text: document.getText() });
    });

    webviewPanel.onDidDispose(() => changeDocSub.dispose());

    webviewPanel.webview.onDidReceiveMessage(async (msg) => {
      switch (msg?.type) {
        case "ready":
          postInit();
          break;
        case "change": {
          const newText: string = msg.text ?? "";
          if (newText === document.getText()) return;
          syncing = true;
          try {
            const edit = new vscode.WorkspaceEdit();
            const fullRange = new vscode.Range(
              document.positionAt(0),
              document.positionAt(document.getText().length),
            );
            edit.replace(document.uri, fullRange, newText);
            await vscode.workspace.applyEdit(edit);
          } finally {
            syncing = false;
          }
          break;
        }
        case "undo":
        case "redo": {
          // Custom editors participate in VS Code's shared UndoRedoService
          // (microsoft/vscode#98288). Because this custom editor is the active
          // editor pane, executing "undo" / "redo" here routes to the backing
          // TextDocument's stack — the same stack the built-in text editor uses.
          await vscode.commands.executeCommand(msg.type === "undo" ? "undo" : "redo");
          break;
        }
      }
    });
  }

  private getHtml(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "dist-webview", "webview.js"),
    );
    const cssPath = path.join(this.context.extensionPath, "dist-webview", "webview.css");
    const cssUri = fs.existsSync(cssPath)
      ? webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "dist-webview", "webview.css"))
      : null;

    const nonce = getNonce();
    const csp =
      `default-src 'none'; ` +
      `img-src ${webview.cspSource} data:; ` +
      `style-src ${webview.cspSource} 'unsafe-inline'; ` +
      `script-src 'nonce-${nonce}'; ` +
      `font-src ${webview.cspSource};`;

    return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    ${cssUri ? `<link rel="stylesheet" href="${cssUri}" />` : ""}
    <style>html,body{margin:0;padding:0;height:100%;background:#1e1e1e;color:#ddd;}</style>
  </head>
  <body>
    <div id="root"></div>
    <script nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>`;
  }
}

function getNonce(): string {
  let text = "";
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) text += chars.charAt(Math.floor(Math.random() * chars.length));
  return text;
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      YaminEditorProvider.viewType,
      new YaminEditorProvider(context),
      { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: true },
    ),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("yamin.openEditor", async () => {
      const active = vscode.window.activeTextEditor;
      if (!active) {
        vscode.window.showInformationMessage("Yamin: no active file to open.");
        return;
      }
      await vscode.commands.executeCommand(
        "vscode.openWith",
        active.document.uri,
        YaminEditorProvider.viewType,
        vscode.ViewColumn.Beside,
      );
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("yamin.openBlank", async () => {
      const doc = await vscode.workspace.openTextDocument({ content: "", language: "plaintext" });
      await vscode.commands.executeCommand("vscode.openWith", doc.uri, YaminEditorProvider.viewType);
    }),
  );
}

export function deactivate(): void {}
