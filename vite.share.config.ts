import { unlinkSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function stableShareNames(): Plugin {
  return {
    name: "stable-share-names",
    generateBundle(_options, bundle) {
      if (!Object.keys(bundle).includes("share.js")) {
        throw new Error("临时查看脚本没有输出为 share.js");
      }
    },
    writeBundle() {
      try {
        unlinkSync("public/share-assets/share.html");
      } catch {
        // 说明页由 Worker 返回，静态 html 不需要留下。
      }
    },
  };
}

export default defineConfig({
  publicDir: false,
  plugins: [react(), tailwindcss(), stableShareNames()],
  base: "/share-assets/",
  build: {
    outDir: "public/share-assets",
    emptyOutDir: true,
    cssCodeSplit: false,
    modulePreload: false,
    assetsDir: "media",
    rollupOptions: {
      input: "share.html",
      output: {
        entryFileNames: "share.js",
        inlineDynamicImports: true,
        assetFileNames(info) {
          const source = info.names?.[0] ?? "";
          if (source.endsWith(".css")) return "share.css";
          return "media/[name]-[hash][extname]";
        },
      },
    },
  },
});
