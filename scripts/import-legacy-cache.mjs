import { fileURLToPath } from "node:url";
import { prepareCache } from "../project/projectCache.js";
import { selectedProject } from "./selectedProject.mjs";

// The moved client may contain a different project's history. Never infer its owner.
const { rootPath } = selectedProject({ explicit: true });
const imported = await prepareCache(rootPath, fileURLToPath(new URL("../", import.meta.url)));
console.log("가져온 .gm_cache 항목", imported);
