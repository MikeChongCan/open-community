import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { lingui } from "@lingui/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { brandFromEnv, injectBrand, webManifest } from "@terminus/config/brand";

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

/**
 * Dev server only: index.html and /manifest.webmanifest with the brand from this shell's BRAND_* variables, as the API does
 * for the built app (the build keeps the `<!-- brand -->` marker and the neutral title; the API fills them in at runtime).
 */
function devBrand(): Plugin {
  const brand = () => brandFromEnv(process.env);
  return {
    name: "terminus-dev-brand",
    apply: "serve",
    transformIndexHtml: (html) => injectBrand(html, brand()),
    configureServer(server) {
      server.middlewares.use("/manifest.webmanifest", (_req, res) => {
        res.setHeader("content-type", "application/manifest+json; charset=utf-8");
        res.end(JSON.stringify(webManifest(brand())));
      });
    },
  };
}

export default defineConfig({
  plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react(), lingui({ macroTransform: true }), tailwindcss(), serviceWorkerBuildId(), devBrand()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    port: 5173,
    proxy: { "/rpc": "http://localhost:3000", "/api": "http://localhost:3000", "/files": "http://localhost:3000" },
  },
});
