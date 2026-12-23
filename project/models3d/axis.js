import fs from "node:fs";
import path from "node:path";

export function readUpAxisOverride(root) {
  const settingsFile = path.join(root, ".gm_cache", "3d_models", "settings.json");
  if (!fs.existsSync(settingsFile)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    return parsed?.upAxis === "+Z" || parsed?.upAxis === "-Y" ? parsed.upAxis : null;
  } catch {
    return null;
  }
}

// Prefer explicit project editor setting (.gm_cache/3d_models/settings.json),
// then fall back to the installed runtime macro so existing games stay compatible.
export function projectUpAxis(root) {
  const override = readUpAxisOverride(root);
  if (override) return override;
  const file = path.join(root, "scripts", "scr_gma_3d", "scr_gma_3d.gml");
  if (!fs.existsSync(file)) {
    return fs.existsSync(path.join(root,"objects","obj_gma_3d_prop","obj_gma_3d_prop.yy")) ? "-Y" : "+Z";
  }
  const fd = fs.openSync(file,"r");
  try {
    const header = Buffer.alloc(512);
    const length = fs.readSync(fd,header,0,header.length,0);
    return /^#macro GMA_Z_UP true\s*$/m.test(header.toString("utf8",0,length)) ? "+Z" : "-Y";
  } finally { fs.closeSync(fd); }
}
