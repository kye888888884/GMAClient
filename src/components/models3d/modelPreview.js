import * as THREE from "three";
import { decodeGmvb, GMVB_STRIDE } from "../../shared/gmvbCodec";
import { gmSpace } from "./gmSpace";

const PREVIEW_SIZE = 128;
const listeners = new Map();
const memoryUrls = new Map();
const inFlight = new Map();
const failedKeys = new Set();
const queue = [];

let draining = false;
let sharedRenderer = null;

function notify(name, url) {
  const subs = listeners.get(name);
  if (!subs) return;
  for (const fn of subs) fn(url);
}

function getRenderer() {
  if (sharedRenderer) {
    if (!sharedRenderer.getContext().isContextLost()) return sharedRenderer;
    try { sharedRenderer.dispose(); } catch {}
    sharedRenderer = null;
  }
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true
  });
  renderer.domElement.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
  }, false);
  renderer.setPixelRatio(1);
  renderer.setSize(PREVIEW_SIZE, PREVIEW_SIZE, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  sharedRenderer = renderer;
  return renderer;
}

function loadTextureAsync(spriteName, subimg, repeat, cacheKeySuffix) {
  return new Promise(resolve => {
    const url = `/local/sprites/${encodeURIComponent(spriteName)}/frame/${subimg}${cacheKeySuffix ? `?v=${encodeURIComponent(cacheKeySuffix)}` : ""}`;
    let settled = false;
    const finish = tex => {
      if (settled) {
        tex?.dispose();
        return;
      }
      settled = true;
      resolve(tex);
    };
    const timer = setTimeout(() => finish(null), 2500);
    const loader = new THREE.TextureLoader();
    loader.load(
      url,
      tex => {
        clearTimeout(timer);
        if (settled) {
          tex.dispose();
          return;
        }
        tex.flipY = false;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.magFilter = THREE.NearestFilter;
        tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        finish(tex);
      },
      undefined,
      () => {
        clearTimeout(timer);
        finish(null);
      }
    );
  });
}

async function renderGmvbToBlob(name, buildVersion, zUp) {
  const url = `/local/models3d/${encodeURIComponent(name)}/gmvb?v=${encodeURIComponent(String(buildVersion ?? Date.now()))}`;
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error("gmvb load failed");
  const data = decodeGmvb(await response.arrayBuffer());
  if (!data.submeshes?.length) throw new Error("empty gmvb");

  const renderer = getRenderer();
  const scene = new THREE.Scene();
  const world = gmSpace(scene, zUp);
  const disposables = [];
  const textures = new Map();

  try {
    for (const sm of data.submeshes) {
      const n = sm.vertexCount;
      if (!n) continue;
      const pos = new Float32Array(n * 3);
      const normal = new Float32Array(n * 3);
      const uv = new Float32Array(n * 2);
      const color = new Uint8Array(n * 4);
      const bytes = sm.vertexData;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let i = 0; i < n; i++) {
        const start = i * GMVB_STRIDE;
        for (let k = 0; k < 3; k++) {
          pos[i * 3 + k] = view.getFloat32(start + 4 * k, true);
          normal[i * 3 + k] = view.getFloat32(start + 12 + 4 * k, true);
        }
        for (let k = 0; k < 4; k++) color[i * 4 + k] = bytes[start + 24 + k];
        uv[i * 2] = view.getFloat32(start + 28, true);
        uv[i * 2 + 1] = view.getFloat32(start + 32, true);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
      geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      geo.setAttribute("color", new THREE.BufferAttribute(color, 4, true));
      let map = null;
      if (sm.spriteName) {
        const texKey = `${sm.spriteName}:${sm.subimg}:${sm.texRepeat ? 1 : 0}`;
        if (!textures.has(texKey)) {
          textures.set(texKey, await loadTextureAsync(sm.spriteName, sm.subimg, sm.texRepeat, buildVersion));
        }
        map = textures.get(texKey);
      }
      const mat = new THREE.MeshLambertMaterial({
        map,
        vertexColors: true,
        side: THREE.DoubleSide,
        alphaTest: 0.01
      });
      disposables.push(geo, mat);
      world.add(new THREE.Mesh(geo, mat));
    }

    world.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(world);
    if (box.isEmpty()) throw new Error("empty bounds");

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1e-3);

    const camera = new THREE.PerspectiveCamera(35, 1, maxDim * 0.01, maxDim * 50);
    camera.up.set(0, zUp ? 0 : 1, zUp ? 1 : 0);

    const dir = (zUp
      ? new THREE.Vector3(1.15, -1.5, 1.05)
      : new THREE.Vector3(1.15, 1.05, 1.5)
    ).normalize();
    const right = new THREE.Vector3().crossVectors(camera.up, dir).normalize();
    const up = new THREE.Vector3().crossVectors(dir, right);
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const corner = new THREE.Vector3();
    let dist = maxDim * 1.4;
    for (let n = 0; n < 8; n++) {
      corner.set(n & 1 ? size.x : -size.x, n & 2 ? size.y : -size.y, n & 4 ? size.z : -size.z).multiplyScalar(0.5);
      const projected = Math.max(Math.abs(corner.dot(right)), Math.abs(corner.dot(up)));
      dist = Math.max(dist, corner.dot(dir) + (projected * 1.18) / tanHalf);
    }
    camera.position.copy(dir).multiplyScalar(dist).add(center);
    camera.lookAt(center);
    camera.updateMatrixWorld(true);

    const keyLight = new THREE.DirectionalLight(0xfff7ea, 2.2);
    keyLight.position.copy(camera.position).addScaledVector(right, dist * 0.6).addScaledVector(up, dist * 0.8);
    const fillLight = new THREE.DirectionalLight(0xbcd8ff, 0.85);
    fillLight.position.copy(camera.position).addScaledVector(right, -dist * 0.8).addScaledVector(up, -dist * 0.2);
    scene.add(new THREE.AmbientLight(0xffffff, 1.1), keyLight, fillLight);

    if (renderer.getContext().isContextLost()) {
      throw new Error("webgl context lost");
    }
    renderer.clear();
    renderer.render(scene, camera);
    if (renderer.getContext().isContextLost()) {
      throw new Error("webgl context lost during render");
    }

    return await new Promise((resolve, reject) => {
      renderer.domElement.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error("toBlob failed"));
      }, "image/png");
    });
  } finally {
    for (const item of disposables) item.dispose();
    for (const tex of textures.values()) tex?.dispose();
  }
}

async function runTask(task) {
  const { name, buildVersion, zUp, key } = task;
  try {
    const blob = await renderGmvbToBlob(name, buildVersion, zUp);
    let finalUrl = "";
    try {
      const putRes = await fetch(`/local/models3d/${encodeURIComponent(name)}/preview`, {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: blob
      });
      if (putRes.ok) {
        const meta = await putRes.json().catch(() => ({}));
        finalUrl = `/local/models3d/${encodeURIComponent(name)}/preview?v=${Math.floor(meta.mtimeMs ?? Date.now())}`;
      }
    } catch {
      // Fall back to in-memory object URL if persisting fails.
    }
    if (!finalUrl) {
      finalUrl = URL.createObjectURL(blob);
    }
    const prev = memoryUrls.get(name);
    if (prev?.url?.startsWith("blob:") && prev.url !== finalUrl) {
      URL.revokeObjectURL(prev.url);
    }
    memoryUrls.set(name, { key, url: finalUrl });
    failedKeys.delete(key);
    notify(name, finalUrl);
  } catch {
    failedKeys.add(key);
    notify(name, "");
  } finally {
    inFlight.delete(key);
  }
}

function drainQueue() {
  if (draining) return;
  draining = true;
  (async () => {
    while (queue.length) {
      const task = queue.shift();
      await runTask(task);
    }
    draining = false;
  })();
}

export function previewKey(name, buildMtimeMs, upAxis) {
  return `${name}:${Math.floor(buildMtimeMs ?? 0)}:${upAxis === "-Y" ? "-Y" : "+Z"}`;
}

export function getModelPreviewUrl(name, model, upAxis = "+Z") {
  if (!name || !model?.build) return "";
  const key = previewKey(name, model.build.mtimeMs, upAxis);
  const mem = memoryUrls.get(name);
  if (mem?.key === key && mem.url) return mem.url;
  if (model.preview?.mtimeMs && model.preview.mtimeMs >= model.build.mtimeMs) {
    return `/local/models3d/${encodeURIComponent(name)}/preview?v=${Math.floor(model.preview.mtimeMs)}`;
  }
  return "";
}

export function requestModelPreview(name, model, upAxis = "+Z", force = false) {
  if (!name || !model?.build) return;
  const zUp = upAxis !== "-Y";
  const key = previewKey(name, model.build.mtimeMs, upAxis);
  if (!force) {
    if (memoryUrls.get(name)?.key === key) return;
    if (model.preview?.mtimeMs && model.preview.mtimeMs >= model.build.mtimeMs) return;
    if (failedKeys.has(key)) return;
  } else {
    failedKeys.delete(key);
    const prev = memoryUrls.get(name);
    if (prev?.url?.startsWith("blob:")) URL.revokeObjectURL(prev.url);
    memoryUrls.delete(name);
  }
  if (inFlight.has(key)) return;
  inFlight.set(key, true);
  queue.push({ name, buildVersion: model.version ?? model.build.mtimeMs, zUp, key });
  drainQueue();
}

export function regenerateModelPreview(name, buildVersion = Date.now(), upAxis = "+Z") {
  if (!name) return;
  const zUp = upAxis !== "-Y";
  const key = `${name}:regen:${buildVersion}:${zUp ? "+Z" : "-Y"}`;
  if (inFlight.has(key)) return;
  inFlight.set(key, true);
  queue.push({ name, buildVersion, zUp, key });
  drainQueue();
}

export function forgetModelPreview(name) {
  if (!name) return;
  const prev = memoryUrls.get(name);
  if (prev?.url?.startsWith("blob:")) URL.revokeObjectURL(prev.url);
  memoryUrls.delete(name);
  for (const key of failedKeys) {
    if (key.startsWith(name + ":")) failedKeys.delete(key);
  }
}

export function subscribeModelPreview(name, listener) {
  if (!name) return () => {};
  let set = listeners.get(name);
  if (!set) {
    set = new Set();
    listeners.set(name, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(name);
  };
}
