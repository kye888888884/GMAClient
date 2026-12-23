import * as THREE from "three";
import { parseSmfPackage } from "./smfParser.ts";

const extension = name => name.split(".").pop().toLowerCase();
const formats = ["glb","gltf","obj","fbx","smf","blend"];
const basename = value => decodeURIComponent(value.split(/[\\/]/).pop()).toLowerCase();

export async function prepareFiles(input) {
  const files = [...input];
  const models = files.filter(f => formats.includes(extension(f.name)));
  if (models.length !== 1) throw new Error("모델 파일 한 개와 필요한 MTL, BIN, 이미지 파일을 함께 선택하세요.");
  const main = models[0];
  const ordered = [main, ...files.filter(f => f !== main)];
  if (extension(main.name) === "blend") {
    const form = new FormData();
    form.append("file", main);
    const response = await fetch("/local/models3d/convert-blend", { method: "POST", body: form });
    if (!response.ok) throw new Error((await response.json()).error);
    ordered.unshift(new File([await response.blob()], "converted.glb"));
  }
  return ordered;
}

export async function readArchive(model) {
  const response = await fetch("/local/models3d/" + encodeURIComponent(model.name) + "/source");
  if (!response.ok) throw new Error("모델 원본 파일을 열 수 없습니다.");
  const archive = await response.blob();
  let offset = 0;
  return model.files.map(({name,size}) => {
    const data = archive.slice(offset, offset+size);
    offset += size;
    return new File([data],name);
  });
}

function smfMeshes(buffer) {
  const pkg = parseSmfPackage(buffer);
  const embedded = new Set(pkg.textures.map(t => t.name));
  const embeddedLower = new Set(pkg.textures.map(t => t.name.toLowerCase()));
  return pkg.meshes.map(({ name, texture, ...arrays }) => {
    const geometry = new THREE.BufferGeometry();
    for (const [key,array] of Object.entries(arrays)) {
      geometry.setAttribute(key, new THREE.BufferAttribute(array, key === "uv" ? 2 : key === "color" ? 4 : 3));
    }
    if (!arrays.normal.some(Boolean)) geometry.computeVertexNormals();
    const hasEmbedded = !!texture && (embedded.has(texture) || embeddedLower.has(texture.toLowerCase()));
    return {name,...(texture ? {texture} : {}),...(hasEmbedded ? {embeddedTexture:true} : {}),geometry};
  });
}

export async function extractSmfTextures(files) {
  const main = files?.[0];
  if (!main || extension(main.name) !== "smf") return [];
  return parseSmfPackage(await main.arrayBuffer()).textures;
}

export function smfTextureToPng(texture, maxSize = 2048) {
  const { width, height, rgba } = texture;
  const src = document.createElement("canvas");
  src.width = width;
  src.height = height;
  const srcCtx = src.getContext("2d");
  if (!srcCtx) throw new Error("2D 캔버스를 생성할 수 없습니다.");
  const imageData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  srcCtx.putImageData(imageData, 0, 0);
  if (width <= maxSize && height <= maxSize) {
    return { width, height, dataUrl: src.toDataURL("image/png") };
  }
  const scale = maxSize / Math.max(width, height);
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  const dst = document.createElement("canvas");
  dst.width = outW;
  dst.height = outH;
  const dstCtx = dst.getContext("2d");
  if (!dstCtx) throw new Error("2D 캔버스를 생성할 수 없습니다.");
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = "high";
  dstCtx.drawImage(src, 0, 0, outW, outH);
  return { width: outW, height: outH, dataUrl: dst.toDataURL("image/png") };
}

function extract(root) {
  const results = [];
  root.updateMatrixWorld(true);
  root.traverse(node => {
    if (!node.isMesh) return;
    const src = node.geometry;
    const groups = src.groups.length ? src.groups : [{ start: 0, count: src.index?.count ?? src.attributes.position.count, materialIndex: 0 }];
    const mirrored = node.matrixWorld.determinant() < 0;
    for (const { start,count,materialIndex } of groups) {
      if (!count) continue;
      if (count % 3) throw new Error("삼각형으로 구성된 메시만 지원합니다.");
      const material = Array.isArray(node.material) ? node.material[materialIndex] : node.material;
      const name = [node.name,material?.name].filter(Boolean).join(" / ") || "Mesh " + (results.length+1);
      const geometry = new THREE.BufferGeometry();
      for (const key of ["position","normal","uv","color"]) {
        const srcAttr = src.attributes[key];
        if (!srcAttr) continue;
        const stride = srcAttr.itemSize;
        const data = new Float32Array(count * stride);
        for (let i = 0; i < count; i++) {
          const corner = mirrored && i%3 ? i + (i%3 === 1 ? 1 : -1) : i;
          const vi = src.index ? src.index.getX(start+corner) : start+corner;
          for (let j = 0; j < stride; j++) {
            const value = srcAttr.getComponent(vi,j);
            if (!Number.isFinite(value)) throw new Error("정점 데이터를 확인하세요.");
            data[i*stride+j] = value;
          }
        }
        geometry.setAttribute(key,new THREE.BufferAttribute(data,stride));
      }
      if (!geometry.attributes.uv) geometry.setAttribute("uv",new THREE.BufferAttribute(new Float32Array(count*2),2));
      if (!geometry.attributes.normal) geometry.computeVertexNormals();
      geometry.applyMatrix4(node.matrixWorld);
      results.push({name,geometry});
    }
  });
  if (!results.length) throw new Error("불러올 수 있는 삼각형 메시가 없습니다.");
  return results;
}

export async function importMeshes(files) {
  const [main] = files;
  const type = extension(main.name);
  if (type === "smf") return smfMeshes(await main.arrayBuffer());
  const manager = new THREE.LoadingManager();
  const urls = new Map();
  // Only selected sidecars are available to the loaders. Never fetch a path from the project server.
  manager.setURLModifier(url => {
    if (/^(blob:|data:)/i.test(url)) return url;
    const key = basename(url);
    const file = files.find(f => f.name.toLowerCase() === key);
    if (!file) {
      if (/\.(png|jpe?g|webp|bmp|tga|gif)$/i.test(key)) return "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";
      throw new Error(key + " 파일도 함께 선택하세요.");
    }
    if (!urls.has(key)) urls.set(key,URL.createObjectURL(file));
    return urls.get(key);
  });
  let root;
  try {
    if (type === "obj") {
      const { OBJLoader } = await import("three/addons/loaders/OBJLoader.js");
      const loader = new OBJLoader(manager);
      const mtl = files.find(f => extension(f.name) === "mtl");
      if (mtl) {
        const { MTLLoader } = await import("three/addons/loaders/MTLLoader.js");
        loader.setMaterials(new MTLLoader(manager).parse(await mtl.text(),""));
      }
      root = loader.parse(await main.text());
    } else if (type === "fbx") {
      const { FBXLoader } = await import("three/addons/loaders/FBXLoader.js");
      root = new FBXLoader(manager).parse(await main.arrayBuffer(),"");
    } else if (type === "gltf" || type === "glb") {
      const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
      root = (await new GLTFLoader(manager).parseAsync(await main.arrayBuffer(),"")).scene;
    } else throw new Error("지원하지 않는 모델입니다.");
    return extract(root);
  } finally {
    root?.traverse(node => {
      node.geometry?.dispose();
      node.skeleton?.dispose();
      for (const material of [node.material].flat()) {
        if (!material) continue;
        for (const value of Object.values(material)) {
          if (value?.isTexture) { value.dispose(); value.image?.close?.(); }
        }
        material.dispose();
      }
    });
    urls.forEach(url => URL.revokeObjectURL(url));
  }
}
