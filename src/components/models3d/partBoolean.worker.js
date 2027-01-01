import loadManifold from "manifold-3d";
import wasmUrl from "manifold-3d/manifold.wasm?url";
import { booleanPart } from "./partBoolean.js";

self.onmessage = async ({data:{parts,op}}) => {
  try {
    const kernel = await loadManifold({locateFile:()=>wasmUrl});
    kernel.setup();
    const result = booleanPart(kernel,parts,op);
    self.postMessage({result});
  } catch (error) {
    self.postMessage({error:error.message || "파츠 연산에 실패했습니다."});
  }
};
