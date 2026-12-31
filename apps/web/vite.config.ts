import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const apiTarget = process.env.VITE_DEV_API_TARGET ?? "http://localhost:3000";
const wsTarget = apiTarget.replace(/^http/, "ws");

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
      "/ws": {
        target: wsTarget,
        ws: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) {
            return undefined;
          }
          if (
            id.includes("/react/") ||
            id.includes("/react-dom/") ||
            id.includes("/react-router") ||
            id.includes("/scheduler/") ||
            id.includes("\\react\\") ||
            id.includes("\\react-dom\\") ||
            id.includes("\\react-router") ||
            id.includes("\\scheduler\\")
          ) {
            return "react-vendor";
          }
          if (
            id.includes("@codemirror/lang-") ||
            id.includes("@lezer/cpp") ||
            id.includes("@lezer/java") ||
            id.includes("@lezer/javascript") ||
            id.includes("@lezer/python") ||
            id.includes("@lezer/lr")
          ) {
            return undefined;
          }
          if (
            id.includes("@codemirror/") ||
            id.includes("/codemirror/") ||
            id.includes("\\codemirror\\") ||
            id.includes("@lezer/") ||
            id.includes("y-codemirror.next") ||
            id.includes("style-mod") ||
            id.includes("w3c-keyname") ||
            id.includes("crelt")
          ) {
            return "codemirror-core";
          }
          if (
            id.includes("/yjs/") ||
            id.includes("\\yjs\\") ||
            id.includes("y-protocols") ||
            id.includes("/lib0/") ||
            id.includes("\\lib0\\")
          ) {
            return "yjs-collab";
          }
          return undefined;
        },
      },
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
  },
});
