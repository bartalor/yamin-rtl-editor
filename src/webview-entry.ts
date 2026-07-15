// Runs inside the VS Code webview. Mounts the editor into #root and
// bridges buffer state to the extension host over postMessage.
//
// Protocol (webview <-> extension):
//   host -> webview: { type: "init", text, uri, baseDirection }
//   host -> webview: { type: "setText", text }         // reload from disk
//   host -> webview: { type: "setDiff", text | null }  // show diff against
//   webview -> host: { type: "ready" }
//   webview -> host: { type: "change", text }          // dirty state
//
// Save/undo/redo go through VS Code's normal document mechanisms — for a
// CustomTextEditorProvider the host applies WorkspaceEdits it computes from
// { type: "change" } messages, so Ctrl+S / Ctrl+Z at the VS Code level work.

import { Editor } from "./editor.js";
import "./editor.css";

interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState<T = unknown>(): T | undefined;
  setState<T = unknown>(state: T): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();

const root = document.getElementById("root")!;
root.style.height = "100vh";
root.style.width = "100vw";

const editor = new Editor(root, {
  initialText: "",
  baseDirection: "auto",
});

let suppressChange = false;

editor.onChange(() => {
  if (suppressChange) return;
  vscode.postMessage({ type: "change", text: editor.getText() });
});

window.addEventListener("message", (event) => {
  const msg = event.data;
  switch (msg?.type) {
    case "init":
    case "setText": {
      suppressChange = true;
      editor.setText(msg.text ?? "");
      if (msg.baseDirection) editor.setBaseDirection(msg.baseDirection);
      suppressChange = false;
      break;
    }
    case "setDiff": {
      editor.setDiffAgainst(msg.text ?? null);
      break;
    }
    case "setBaseDirection": {
      editor.setBaseDirection(msg.direction);
      break;
    }
  }
});

vscode.postMessage({ type: "ready" });
editor.focus();
