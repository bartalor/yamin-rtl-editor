import { defineConfig } from "vite";
import { resolve } from "path";

// Two-mode config: default dev serves the standalone demo (index.html);
// build produces a single-file IIFE bundle for the VS Code webview.
export default defineConfig(({ command }) => {
  if (command === "serve") {
    return {};
  }
  return {
    build: {
      outDir: "dist-webview",
      emptyOutDir: true,
      lib: {
        entry: resolve(__dirname, "src/webview-entry.ts"),
        name: "YaminWebview",
        formats: ["iife"],
        fileName: () => "webview.js",
      },
      rollupOptions: {
        output: {
          assetFileNames: "webview.[ext]",
          inlineDynamicImports: true,
        },
      },
      cssCodeSplit: false,
    },
  };
});
