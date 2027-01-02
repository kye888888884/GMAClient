import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { proxyTarget, publicAssetUrl } from "./project/localConfig.js";
import { stagedClientBuild } from "./scripts/publishClient.js";

import { themeColors } from "./scripts/themeColors.js";

export default defineConfig({
  css: { postcss: { plugins: [themeColors] } },
  plugins: [react(), tailwindcss(), stagedClientBuild()],
  worker: { format: "es" },
  build: { rollupOptions: { input: { main: "index.html", avoidance: "avoidance/index.html" } } },
  resolve: { alias: { "@gma/live-engine": fileURLToPath(new URL("./live-engine/src/index.ts", import.meta.url)) } },
  define: {
    "import.meta.env.GMA_LIVE": "true",
    "import.meta.env.GMA_AVOIDANCE": "true",
    "import.meta.env.VITE_ASSET_SERVER_URL": JSON.stringify(publicAssetUrl)
  },
  server: {
    proxy: {
      "/auth": {
        target: proxyTarget,
        changeOrigin: false
      },
      "/api": {
        target: proxyTarget,
        changeOrigin: true
      },
      "/local": {
        target: proxyTarget,
        changeOrigin: true
      }
    }
  }
});
