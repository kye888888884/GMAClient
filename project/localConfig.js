import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

// Keep server.js, the Vite proxy and start.bat on the same project settings.
const files = ["../../../.env", "../.env"].map(file => fileURLToPath(new URL(file, import.meta.url)));
const env = { ...process.env };
dotenv.config({ path: files, processEnv: env, quiet: true });
export const localPort = Number(env.PORT || env.LOCAL_PORT || 5175);
if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
  throw new Error("Invalid local server PORT");
}
export const proxyTarget = env.LOCAL_CLIENT_PROXY_URL || `http://127.0.0.1:${localPort}`;
