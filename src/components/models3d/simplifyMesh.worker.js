import { simplifyParts } from "./simplifyMesh.js";

self.onmessage=({data:{parts,materials,preserve}})=>{
  try {
    self.postMessage(simplifyParts(parts,materials,preserve));
  } catch (error) {
    self.postMessage({error:error.message || "폴리곤 단순화에 실패했습니다."});
  }
};
