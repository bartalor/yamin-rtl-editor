// Runs inside the VS Code webview. Mounts the editor into #root and
// bridges buffer state to the extension host over postMessage.
//
// Protocol (webview <-> extension):
//   host -> webview: { type: "init", text, uri, baseDirection }
//   host -> webview: { type: "setText", text }         // reload from disk
//   host -> webview: { type: "setDiff", text | null }  // show diff against
//   webview -> host: { type: "ready" }
//   webview -> host: { type: "change", text }          // dirty state
//   webview -> host: { type: "undo" }                   // ask VS Code to undo
//   webview -> host: { type: "redo" }                   // ask VS Code to redo
//
// Undo/redo are routed to VS Code so history is shared with the built-in text
// editor and any other view of the same document — there is exactly one stack.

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

editor.onUndoRequest(() => vscode.postMessage({ type: "undo" }));
editor.onRedoRequest(() => vscode.postMessage({ type: "redo" }));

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
