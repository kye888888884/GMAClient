import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { proxyTarget } from "./project/localConfig.js";
import { stagedClientBuild } from "./scripts/publishClient.js";

export default defineConfig({
  plugins: [react(), tailwindcss(), stagedClientBuild()],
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
