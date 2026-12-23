import { cachePath } from "./projectCache.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createBackup } from "./backupManager.js";
import { projectUpAxis } from "./models3d/axis.js";

function validateTransforms(input) {
  if (input == null) return {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw Object.assign(new Error("instanceTransforms 형식이 올바르지 않습니다."), { status: 400 });
  }
  const clean = {};
  for (const [name, entry] of Object.entries(input)) {
    if (!name || typeof name !== "string" || !entry || typeof entry !== "object") continue;
    const z = Number.isFinite(Number(entry.z)) ? Number(entry.z) : 0;
    const rotX = Number.isFinite(Number(entry.rotX)) ? Number(entry.rotX) : 0;
    const rotY = Number.isFinite(Number(entry.rotY)) ? Number(entry.rotY) : 0;
    const scaleZ = Number.isFinite(Number(entry.scaleZ)) ? Number(entry.scaleZ) : 1;
    if (z === 0 && rotX === 0 && rotY === 0 && scaleZ === 1) continue;
    clean[name] = { z, rotX, rotY, scaleZ };
  }
  return clean;
}

function validate({layer3dNames,camera,floorPlane="XZ",instanceTransforms}) {
  if (floorPlane!=="XZ" && floorPlane!=="XY") {
    throw Object.assign(new Error("기준 평면은 XZ 또는 XY여야 합니다."),{status:400});
  }
  const point = a => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
  if (!Array.isArray(layer3dNames) || !layer3dNames.every(n=>typeof n === "string" && n.trim()) ||
      (camera !== null && !(point(camera?.pos) && point(camera?.target)))) {
    throw Object.assign(new Error("3D 레이어 또는 카메라 좌표가 올바르지 않습니다."),{status:400});
  }
  const transforms = validateTransforms(instanceTransforms);
  return {
    layer3dNames:[...new Set(layer3dNames)],
    floorPlane,
    camera:camera && {
      pos:camera.pos,target:camera.target,...(camera.basis==="gm" ? {basis:"gm"} : {})
    },
    ...(Object.keys(transforms).length ? { instanceTransforms: transforms } : {})
  };
}

export function registerRoom3d(app, { projectRoot, assertSafeProjectPath, assertResourceIdentifier, roomFiles }) {
  const directory = cachePath(projectRoot, "room_3d");
  const metaFile = name => assertSafeProjectPath(path.join(directory,assertResourceIdentifier(name,"name") + ".json"));
  const route = "/local/rooms/:name/meta3d";
  app.get(route,(req,res)=>{
    const file = metaFile(req.params.name);
    roomFiles(req.params.name);
    const upAxis = projectUpAxis(projectRoot);
    const meta = fs.existsSync(file) ? validate(JSON.parse(fs.readFileSync(file,"utf8"))) :
      {layer3dNames:[],floorPlane:upAxis==="+Z"?"XY":"XZ",camera:null};
    res.set("Cache-Control","no-store").json({...meta,instanceTransforms:meta.instanceTransforms ?? {},upAxis});
  });
  app.put(route,(req,res)=>{
    const file = metaFile(req.params.name);
    roomFiles(req.params.name);
    const meta = validate(req.body ?? {});
    const text = JSON.stringify(meta,null,2)+"\n";
    if (fs.existsSync(file) && fs.readFileSync(file,"utf8") === text) return res.json(meta);
    fs.mkdirSync(directory,{recursive:true});
    assertSafeProjectPath(cachePath(projectRoot, "backup"));
    const tmp = file + "." + randomUUID() + ".tmp";
    try {
      createBackup(projectRoot,file);
      fs.writeFileSync(tmp,text,{flag:"wx"});
      fs.renameSync(tmp,file);
    } finally { fs.rmSync(tmp,{force:true}); }
    res.json(meta);
  });
  return metaFile;
}
