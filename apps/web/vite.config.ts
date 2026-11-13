import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Stamps the service worker (public/sw.js, copied to dist) with this build's id so each release gets its own cache. */
function serviceWorkerBuildId(): Plugin {
  let outDir = "dist";
  return {
    name: "terminus-sw-build-id",
    apply: "build",
    configResolved: (config) => void (outDir = path.resolve(config.root, config.build.outDir)),
    closeBundle() {
      const file = path.join(outDir, "sw.js");
      writeFileSync(file, readFileSync(file, "utf8").replaceAll("__BUILD_ID__", Date.now().toString(36)));
    },
  };
}

export default defineConfig({
  plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react(), tailwindcss(), serviceWorkerBuildId()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    port: 5173,
    proxy: { "/rpc": "http://localhost:3000", "/api": "http://localhost:3000", "/files": "http://localhost:3000" },
  },
});
