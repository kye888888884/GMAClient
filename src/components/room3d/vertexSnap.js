import * as THREE from "three";

const SNAP_RADIUS = 26;
const REVEAL_RADIUS = 110;
const VERTEX_LIMIT = 8192;
const MAX_TARGET_CLOUD = 4096;

const AXIS_VECS = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 1, 0),
  z: new THREE.Vector3(0, 0, 1)
};

// Keep real positions (not bounding-box corners). For large triangle soups retain
// the six extrema and spread the remaining samples across all material groups.
export function uniqueLocalVertices(meshes) {
  const count = meshes.reduce((n, m) => n + m.geometry.attributes.position.count, 0);
  const step = Math.max(1, count / (VERTEX_LIMIT * 4));
  const seen = new Set(), samples = [], extrema = new Array(6);
  let next = 0, index = 0;
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position.array;
    for (let i = 0; i < pos.length; i += 3, index++) {
      for (let axis = 0; axis < 3; axis++) {
        if (!extrema[axis] || pos[i + axis] < extrema[axis][axis]) extrema[axis] = pos.subarray(i, i + 3);
        if (!extrema[axis + 3] || pos[i + axis] > extrema[axis + 3][axis]) extrema[axis + 3] = pos.subarray(i, i + 3);
      }
      if (index < next) continue;
      next += step;
      const key = pos[i] + "," + pos[i + 1] + "," + pos[i + 2];
      if (seen.has(key)) continue;
      seen.add(key);
      samples.push(pos[i], pos[i + 1], pos[i + 2]);
    }
  }
  if (step === 1 && samples.length <= VERTEX_LIMIT * 3) return new Float32Array(samples);
  const result = [];
  seen.clear();
  function keep(x, y, z) {
    const key = x + "," + y + "," + z;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(x, y, z);
  }
  for (const p of extrema) keep(...p);
  const slots = VERTEX_LIMIT - seen.size;
  const total = samples.length / 3;
  for (let i = 0; i < Math.min(total, slots); i++) {
    const j = 3 * Math.floor(i * total / Math.min(total, slots));
    keep(samples[j], samples[j + 1], samples[j + 2]);
  }
  return new Float32Array(result);
}

// Project the local AABB first. A box crossing the eye plane must not be
// rejected on the basis of its front corners alone.
function nearPointer(bounds, matrix, x, y, hw, hh, clip, pad = SNAP_RADIUS) {
  if (!bounds) return true;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, behind = 0;
  for (let i = 0; i < 8; i++) {
    clip.set(bounds[i & 1 ? 3 : 0], bounds[i & 2 ? 4 : 1], bounds[i & 4 ? 5 : 2], 1).applyMatrix4(matrix);
    if (clip.w <= 0) { behind++; continue; }
    const sx = hw * (1 + clip.x / clip.w), sy = hh * (1 - clip.y / clip.w);
    left = Math.min(left, sx); right = Math.max(right, sx);
    top = Math.min(top, sy); bottom = Math.max(bottom, sy);
  }
  if (behind) return behind < 8;
  return x >= left - pad && x <= right + pad && y >= top - pad && y <= bottom + pad;
}

function makePointCloud(color, size, opacity = 0.9) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute([], 3));
  const mat = new THREE.PointsMaterial({
    color,
    size,
    sizeAttenuation: false,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = 12;
  pts.visible = false;
  return pts;
}

function setCloudPositions(pts, flat) {
  if (!flat.length) {
    pts.visible = false;
    return;
  }
  const attr = pts.geometry.getAttribute("position");
  const arr = new Float32Array(flat);
  if (!attr || attr.count !== arr.length / 3) {
    pts.geometry.setAttribute("position", new THREE.BufferAttribute(arr, 3));
  } else {
    attr.array.set(arr);
    attr.needsUpdate = true;
  }
  pts.geometry.computeBoundingSphere();
  pts.visible = true;
}

export function createVertexSnap({ canvas, camera, cameraRef, world, entries, hud, marker, updateVisual, guides, getSpace, request }) {
  const activeCamera = () => (cameraRef ? cameraRef.current : camera);
  const view = new THREE.Matrix4();
  const mvp = new THREE.Matrix4();
  const invWorld = new THREE.Matrix4();
  const clip = new THREE.Vector4();
  const point = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const worldPt = new THREE.Vector3();
  const camNormal = new THREE.Vector3();
  const dragPlane = new THREE.Plane();
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const cursor = new THREE.Vector2(Infinity, Infinity);

  const sourceCloud = makePointCloud(0xffce37, 6, 0.9);
  const targetCloud = makePointCloud(0x28f5e3, 5.5, 0.85);
  world.add(sourceCloud, targetCloud);

  let source = null;
  let drag = null;
  let held = false;
  let pending = false;
  let lockAxis = "";
  let snapped = false;

  const basisQuat = () => {
    const sp = getSpace?.() === "local" ? "local" : "world";
    return sp === "local" && drag ? drag.startQuat : (sp === "local" && source ? source.root.quaternion : new THREE.Quaternion());
  };
  const lockDir = (key) => AXIS_VECS[key].clone().applyQuaternion(basisQuat()).normalize();

  function updateHud() {
    if (!hud) return;
    const sp = getSpace?.() === "local" ? "Local" : "Global";
    if (!drag) {
      hud.textContent = "Vertex Snap (V): 노란 정점에 마우스를 올려 클릭·드래그 (X/Y/Z 축 고정)";
      return;
    }
    const axisLabel = lockAxis ? ` · ${lockAxis.toUpperCase()} (${sp})` : " · 자유";
    const snapLabel = snapped ? " · 스냅됨" : "";
    hud.textContent = `Vertex Snap${axisLabel}${snapLabel} · X/Y/Z 축 · 놓으면 확정 · Esc 취소`;
  }

  function refreshSourceCloud() {
    if (!source) { sourceCloud.visible = false; return; }
    const vertices = source.visual.userData.uniqueLocalVertices;
    if (!vertices?.length || !source.visual.visible) { sourceCloud.visible = false; return; }
    const mat = source.visual.matrix;
    const flat = new Float32Array(vertices.length);
    for (let i = 0; i < vertices.length; i += 3) {
      tmp.fromArray(vertices, i).applyMatrix4(mat);
      flat[i] = tmp.x;
      flat[i + 1] = tmp.y;
      flat[i + 2] = tmp.z;
    }
    setCloudPositions(sourceCloud, flat);
  }

  function track(event) {
    cursor.set(event.clientX, event.clientY);
    if (drag && (cursor.x !== drag.x || cursor.y !== drag.y)) drag.moved = true;
    if (source) { pending = true; request(); }
  }

  function seedCursor(clientX, clientY) {
    if (Number.isFinite(clientX) && Number.isFinite(clientY)) cursor.set(clientX, clientY);
  }

  function scan() {
    const rect = canvas.getBoundingClientRect();
    const x = cursor.x - rect.left;
    const y = cursor.y - rect.top;
    const hw = rect.width / 2;
    const hh = rect.height / 2;
    if (!Number.isFinite(x) || x < 0 || x > rect.width || y < 0 || y > rect.height) {
      return { found: false, mx: 0, my: 0, targetPts: [] };
    }
    const cam = activeCamera();
    cam.updateMatrixWorld();
    view.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).multiply(world.matrixWorld);
    const snapR2 = SNAP_RADIUS * SNAP_RADIUS;
    const revealR2 = REVEAL_RADIUS * REVEAL_RADIUS;
    let best = snapR2;
    let depth = Infinity;
    let found = false;
    let mx = 0;
    let my = 0;
    const targetPts = [];

    for (const entry of drag ? entries.values() : [source]) {
      if (drag && entry === source) continue;
      const vertices = entry.visual.userData.uniqueLocalVertices;
      if (!vertices?.length || !entry.visual.visible) continue;
      mvp.multiplyMatrices(view, entry.visual.matrix);
      const pad = drag ? REVEAL_RADIUS : SNAP_RADIUS;
      if (!nearPointer(entry.bounds, mvp, x, y, hw, hh, clip, pad)) continue;
      for (let i = 0; i < vertices.length; i += 3) {
        clip.set(vertices[i], vertices[i + 1], vertices[i + 2], 1).applyMatrix4(mvp);
        if (clip.w <= 0 || Math.abs(clip.z) > clip.w || Math.abs(clip.x) > clip.w || Math.abs(clip.y) > clip.w) continue;
        const sx = hw * (1 + clip.x / clip.w);
        const sy = hh * (1 - clip.y / clip.w);
        const d = (sx - x) ** 2 + (sy - y) ** 2;
        if (drag && d <= revealR2 && targetPts.length < MAX_TARGET_CLOUD * 3) {
          tmp.fromArray(vertices, i).applyMatrix4(entry.visual.matrix);
          targetPts.push(tmp.x, tmp.y, tmp.z);
        }
        if (d > best || (d === best && clip.w >= depth)) continue;
        best = d;
        depth = clip.w;
        found = true;
        mx = sx;
        my = sy;
        point.fromArray(vertices, i).applyMatrix4(entry.visual.matrix);
      }
    }
    return { found, mx, my, targetPts };
  }

  function applyFreeMove() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const cam = activeCamera();
    cam.updateMatrixWorld();
    ndc.set(((cursor.x - rect.left) / rect.width) * 2 - 1, 1 - ((cursor.y - rect.top) / rect.height) * 2);
    raycaster.setFromCamera(ndc, cam);
    worldPt.copy(drag.vertex).applyMatrix4(world.matrixWorld);
    cam.getWorldDirection(camNormal).negate();
    dragPlane.setFromNormalAndCoplanarPoint(camNormal, worldPt);
    const hit = raycaster.ray.intersectPlane(dragPlane, tmp);
    if (!hit) return;
    invWorld.copy(world.matrixWorld).invert();
    hit.applyMatrix4(invWorld);
    const delta = hit.sub(drag.vertex);
    if (lockAxis) {
      const dir = lockDir(lockAxis);
      const amount = delta.dot(dir);
      source.root.position.copy(drag.origin).addScaledVector(dir, amount);
    } else {
      source.root.position.copy(drag.origin).add(delta);
    }
  }

  function draw() {
    if (!source || !pending) return;
    pending = false;
    refreshSourceCloud();

    if (drag && !drag.moved && !lockAxis) {
      updateHud();
      return;
    }

    const { found, mx, my, targetPts } = scan();
    snapped = Boolean(drag && found);

    if (drag) {
      setCloudPositions(targetCloud, targetPts);
      if (found) {
        const delta = tmp.copy(point).sub(drag.vertex);
        if (lockAxis) {
          const dir = lockDir(lockAxis);
          source.root.position.copy(drag.origin).addScaledVector(dir, delta.dot(dir));
        } else {
          source.root.position.copy(drag.origin).add(delta);
        }
      } else {
        applyFreeMove();
      }
      updateVisual(source);
      refreshSourceCloud();
      if (lockAxis && guides) {
        guides.show([lockAxis], drag.vertex, basisQuat(), Math.max(1000, (activeCamera().far || 10000) * 0.25));
      } else {
        guides?.hide();
      }
    } else {
      targetCloud.visible = false;
      guides?.hide();
    }

    if (found) {
      marker.style.transform = "translate(" + mx + "px," + my + "px) translate(-50%,-50%)";
      marker.style.background = drag ? "#28f5e3" : "#ffce37";
      marker.style.width = drag ? "14px" : "12px";
      marker.style.height = drag ? "14px" : "12px";
    }
    marker.hidden = !found;
    updateHud();
  }

  function start(entry) {
    source = entry;
    held = true;
    lockAxis = "";
    snapped = false;
    hud.hidden = false;
    updateHud();
    pending = true;
    refreshSourceCloud();
    request();
  }

  function key(rawKey) {
    const k = rawKey.toLowerCase();
    if (!Object.hasOwn(AXIS_VECS, k)) return false;
    lockAxis = lockAxis === k ? "" : k;
    pending = true;
    if (drag) drag.moved = true;
    updateHud();
    request();
    return true;
  }

  function begin(event) {
    track(event);
    draw();
    if (marker.hidden) return;
    drag = {
      origin: source.root.position.clone(),
      startQuat: source.root.quaternion.clone(),
      vertex: point.clone(),
      pointer: event.pointerId,
      x: cursor.x,
      y: cursor.y,
      moved: false
    };
    canvas.setPointerCapture(event.pointerId);
    updateHud();
    request();
  }

  function end(cancel = false) {
    if (drag) {
      const { origin, pointer } = drag;
      drag = null;
      if (cancel) {
        source.root.position.copy(origin);
        updateVisual(source);
      }
      if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    }
    targetCloud.visible = false;
    guides?.hide();
    lockAxis = "";
    snapped = false;
    if (!held || cancel) {
      source = null;
      held = false;
      sourceCloud.visible = false;
      hud.hidden = true;
    }
    marker.hidden = true;
    pending = !!source;
    if (source) updateHud();
    request();
  }

  function release() {
    held = false;
    if (!drag) end();
  }

  function finish(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    track(event);
    draw();
    const { origin } = drag;
    const { position } = source.root;
    const patch = {};
    for (const k of ["x", "y", "z"]) {
      if (Math.abs(position[k] - origin[k]) > 1e-9) patch[k] = position[k];
      else position[k] = origin[k];
    }
    updateVisual(source);
    end();
    return Object.keys(patch).length ? patch : null;
  }

  function dispose() {
    for (const pts of [sourceCloud, targetCloud]) {
      pts.removeFromParent();
      pts.geometry.dispose();
      pts.material.dispose();
    }
  }

  return {
    track,
    seedCursor,
    draw,
    start,
    key,
    begin,
    release,
    finish,
    dispose,
    cancel: () => end(true),
    get source() { return source; },
    get dragging() { return !!drag; }
  };
}
