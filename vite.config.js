import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { proxyTarget, publicAssetUrl } from "./project/localConfig.js";
import { stagedClientBuild } from "./scripts/publishClient.js";

export default defineConfig({
  plugins: [react(), tailwindcss(), stagedClientBuild()],
  define: {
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
