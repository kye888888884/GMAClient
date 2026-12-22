import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

// Keep localServer.js, the Vite proxy and start.bat on the same project settings.
function readEnv(file) {
  const values = {};
  dotenv.config({ path: fileURLToPath(new URL(file, import.meta.url)), processEnv: values, quiet: true });
  return values;
}

const client = readEnv("../.env");
const root = process.env.GMA_DATA_DIR ? {} : readEnv("../../../.env");
// The source workspace can share project selection. Installed clients use their own environment.
export const projectPath = process.env.GM_PROJECT_PATH ?? client.GM_PROJECT_PATH ?? root.GM_PROJECT_PATH;
const env = { ...client, ...root, ...process.env };
// The shared .env PORT belongs to the asset server behind Cloudflare.
const loopbackPort = env.GM_CLIENT_URL?.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/i)?.[1];
export const localPort = Number(process.env.PORT || client.PORT || env.LOCAL_PORT || loopbackPort || 5176);
if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
  throw new Error("Invalid local server PORT");
}
export const proxyTarget = env.LOCAL_CLIENT_PROXY_URL || `http://127.0.0.1:${localPort}`;

// Cloudflare handles HTTPS on the public domain and forwards to the origin PORT.
const domain = (env.DOMAIN_NAME?.trim() || "gma.dengol.win").replace(/^https?:\/\//i, "");
export const publicAssetUrl = new URL(`https://${domain}`).origin;
export const assetServerUrl = (env.ASSET_SERVER_URL?.trim() || publicAssetUrl).replace(/\/+$/, "");
