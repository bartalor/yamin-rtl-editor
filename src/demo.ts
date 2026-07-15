import { Editor } from "./editor.js";

const initial =
  `שלום עולם — Hello world\n` +
  `זהו עורך טקסט RTL-first.\n` +
  `Mixed line: קוד בעברית and English side-by-side.\n` +
  `العربية أيضاً مدعومة هنا.\n` +
  `\n` +
  `// try editing, selecting across bidi runs, undo/redo (Ctrl+Z)\n` +
  `function greet(name) {\n` +
  `  return "שלום, " + name + "!";\n` +
  `}\n`;

const original = initial;

const editor = new Editor(document.getElementById("editor")!, {
  initialText: initial,
  baseDirection: "auto",
});

const diffEditor = new Editor(document.getElementById("editor-diff")!, {
  initialText: initial,
  baseDirection: "auto",
  readOnly: true,
});

let diffOn = false;
const refreshDiff = () => {
  diffEditor.setText(editor.getText());
  diffEditor.setDiffAgainst(diffOn ? original : null);
};
editor.onChange(refreshDiff);
refreshDiff();

document.getElementById("btn-rtl")!.addEventListener("click", () => {
  editor.setBaseDirection("rtl");
  diffEditor.setBaseDirection("rtl");
});
document.getElementById("btn-ltr")!.addEventListener("click", () => {
  editor.setBaseDirection("ltr");
  diffEditor.setBaseDirection("ltr");
});
document.getElementById("btn-diff")!.addEventListener("click", () => {
  diffOn = !diffOn;
  refreshDiff();
  document.getElementById("status")!.textContent = diffOn ? " diff: ON" : "";
});

editor.focus();
