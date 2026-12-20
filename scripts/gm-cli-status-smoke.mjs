import path from "node:path";
import { fileURLToPath } from "node:url";
import { GmCliBridge } from "../project/gmCliBridge.js";

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptsDirectory, "../..");
const bridge = new GmCliBridge(projectRoot);
const status = await bridge.status();

console.log(JSON.stringify({
  ok: status.available === true,
  ...status
}));

if (!status.available) {
  throw new Error(`gm-cli status unavailable: ${status.error}`);
}
