import path from "node:path";
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

// Keep localServer.js, the Vite proxy and start.bat on the same project settings.
function readEnv(file) {
  const values = {};
  dotenv.config({ path: fileURLToPath(new URL(file, import.meta.url)), processEnv: values, quiet: true });
  return values;
}

const client = readEnv("../.env");
const root = process.env.GMA_DATA_DIR ? {} : readEnv("../../.env");

export function projectArgument(args = process.argv.slice(2)) {
  const index = args.findIndex(arg => arg === "--project" || arg.startsWith("--project="));
  if (index < 0) return undefined;
  const value = (args[index] === "--project" ? args[index + 1] : args[index].slice("--project=".length))?.trim();
  if (!value || value.startsWith("--")) throw new Error("--project 뒤에 폴더 또는 .yyp 경로를 입력하세요.");
  return path.resolve(process.env.INIT_CWD || process.cwd(), value);
}

function configuredProject(source) {
  return source.GM_PROJECT_DIR?.trim() || source.GM_PROJECT_PATH?.trim();
}

// An explicitly empty process setting lets isolated tools opt out of .env selection.
const processProject = configuredProject(process.env);
const isolated = process.env.GM_PROJECT_DIR === "" || process.env.GM_PROJECT_PATH === "";
export const projectPath = projectArgument() || processProject ||
  (isolated ? undefined : configuredProject(client) || configuredProject(root));
const env = { ...root, ...client, ...process.env };
// The shared .env PORT belongs to the asset server behind Cloudflare.
const loopbackPort = env.GM_CLIENT_URL?.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/i)?.[1];
export const localPort = Number(process.env.PORT || client.PORT || env.LOCAL_PORT || loopbackPort || 5176);
if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
  throw new Error("Invalid local server PORT");
}
export const proxyTarget = env.LOCAL_CLIENT_PROXY_URL || `http://127.0.0.1:${localPort}`;
// Only Vite uses this target. The installed UI still uses the public HTTPS origin.
export const assetProxyTarget = env.ASSET_SERVER_URL?.trim() || `http://127.0.0.1:${root.PORT || 4000}`;

// Cloudflare handles HTTPS on the public domain and forwards to the origin PORT.
const domain = (env.DOMAIN_NAME?.trim() || "gma.dengol.win").replace(/^https?:\/\//i, "");
export const publicAssetUrl = new URL(`https://${domain}`).origin;
export const assetServerUrl = (env.ASSET_SERVER_URL?.trim() || publicAssetUrl).replace(/\/+$/, "");
