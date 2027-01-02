import { selectedProject } from "./selectedProject.mjs";
import { GmCliBridge } from "../project/gmCliBridge.js";

const { rootPath, yypPath } = selectedProject();
const bridge = new GmCliBridge(rootPath, yypPath);
const status = await bridge.status();

console.log(JSON.stringify({
  ok: status.available === true,
  ...status
}));

if (!status.available) {
  throw new Error(`gm-cli status unavailable: ${status.error}`);
}
