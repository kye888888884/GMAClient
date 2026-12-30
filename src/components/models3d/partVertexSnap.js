import * as THREE from "three";
import { displayPoint } from "./gmSpace.js";
import { partMatrix, toEditable } from "./editableMesh.js";
import { axes, transformTarget } from "./transform.js";
import { beginPreview } from "./meshOverlay.js";

const SNAP_RADIUS = 26;
const REVEAL_RADIUS = 110;
const VERTEX_LIMIT = 8192;

// Collect deduplicated model-space vertices for a block part (exact mesh positions,
// including edited meshes, keeping extrema if a mesh exceeds VERTEX_LIMIT).
export function collectPartVertices(part) {
  const mesh = toEditable(part);
  const raw = mesh?.vertices;
  if (!raw?.length) return new Float32Array(0);
  const frame = partMatrix(part);
  const tmp = new THREE.Vector3();
  const count = raw.length;
  const step = Math.max(1, count / (VERTEX_LIMIT * 4));
  const seen = new Set();
  const samples = [];
  const extrema = new Array(6);
  let next = 0;

  for (let i = 0; i < count; i++) {
    tmp.fromArray(raw[i]).applyMatrix4(frame);
    const x = tmp.x, y = tmp.y, z = tmp.z;
    if (!extrema[0] || x < extrema[0][0]) extrema[0] = [x, y, z];
    if (!extrema[1] || y < extrema[1][1]) extrema[1] = [x, y, z];
    if (!extrema[2] || z < extrema[2][2]) extrema[2] = [x, y, z];
    if (!extrema[3] || x > extrema[3][0]) extrema[3] = [x, y, z];
    if (!extrema[4] || y > extrema[4][1]) extrema[4] = [x, y, z];
    if (!extrema[5] || z > extrema[5][2]) extrema[5] = [x, y, z];
    if (i < next) continue;
    next += step;
    const key = x + "," + y + "," + z;
    if (seen.has(key)) continue;
    seen.add(key);
    samples.push(x, y, z);
  }

  if (step === 1 && samples.length <= VERTEX_LIMIT * 3) return new Float32Array(samples);
  const result = [];
  seen.clear();
  const keep = (x, y, z) => {
    const key = x + "," + y + "," + z;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(x, y, z);
  };
  for (const p of extrema) if (p) keep(p[0], p[1], p[2]);
  const slots = Math.max(0, VERTEX_LIMIT - seen.size);
  const total = samples.length / 3;
  const take = Math.min(total, slots);
  for (let i = 0; i < take; i++) {
    const j = 3 * Math.floor(i * total / take);
    keep(samples[j], samples[j + 1], samples[j + 2]);
  }
  return new Float32Array(result);
}

export function computeSnapDelta(sourceVertex, targetPoint, lockAxis = "", basisQuat = null) {
  const delta = new THREE.Vector3().subVectors(targetPoint, sourceVertex);
  if (lockAxis && Object.hasOwn(axes, lockAxis)) {
    const dir = axes[lockAxis].clone();
    if (basisQuat) dir.applyQuaternion(basisQuat);
    dir.normalize();
    return dir.multiplyScalar(delta.dot(dir));
  }
  return delta;
}

export function applyPartTranslation(parts, indices, delta) {
  if (!delta || (Math.abs(delta.x) <= 1e-9 && Math.abs(delta.y) <= 1e-9 && Math.abs(delta.z) <= 1e-9)) {
    return parts;
  }
  const selected = new Set(indices);
  return parts.map((p, i) => (
    selected.has(i) ? { ...p, x: p.x + delta.x, y: p.y + delta.y, z: p.z + delta.z } : p
  ));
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
  if (!flat?.length) {
    pts.visible = false;
    return;
  }
  const attr = pts.geometry.getAttribute("position");
  const count = flat.length / 3;
  if (!attr || attr.count !== count) {
    // Always copy so later attr.array.set(...) calls never mutate caller buffers (e.g. sourceBaseVerts).
    pts.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(flat), 3));
  } else {
    attr.array.set(flat);
    attr.needsUpdate = true;
  }
  pts.geometry.computeBoundingSphere();
  pts.visible = true;
}

function partBasisQuat(part) {
  const q = new THREE.Quaternion();
  if (!part) return q;
  const rad = THREE.MathUtils.degToRad;
  return q.setFromEuler(new THREE.Euler(rad(part.rotX), rad(part.rotY), rad(part.rotZ)));
}

export function createPartVertexSnap({ view, parts, selection, objects, cages, hud, marker, guide, spaceRef, request }) {
  const { scene, canvas, controls } = view;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const dragPlane = new THREE.Plane();
  const camNormal = new THREE.Vector3();
  const anchorDisplay = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const cursor = new THREE.Vector2(Infinity, Infinity);
  const deltaMatrix = new THREE.Matrix4();

  const sourceCloud = makePointCloud(0xffce37, 6.5, 0.92);
  const targetCloud = makePointCloud(0x28f5e3, 6, 0.88);
  scene.add(sourceCloud, targetCloud);

  const selectedIndices = selection.objects.filter((i) => parts[i]?.visible);
  const selectedSet = new Set(selectedIndices);
  const otherIndices = parts.flatMap((p, i) => (p?.visible && !selectedSet.has(i) ? [i] : []));

  let active = false;
  let held = false;
  let pending = false;
  let lockAxis = "";
  let snapped = false;
  let drag = null;
  let sourceBaseVerts = null;
  let sourceMovedVerts = null;
  let targetClouds = [];

  const getSpace = () => (spaceRef?.current === "local" ? "local" : "world");
  const getBasisQuat = () => (getSpace() === "local" && selectedIndices.length ? partBasisQuat(parts[selectedIndices[0]]) : new THREE.Quaternion());

  function updateHud() {
    if (!hud || !active) return;
    const sp = getSpace() === "local" ? "Local" : "Global";
    hud.dataset.mode = "snap";
    if (!drag) {
      hud.textContent = otherIndices.length
        ? "Vertex Snap (V): 노란 정점에 마우스를 올려 클릭·드래그 (X/Y/Z 축 고정 · Esc 취소)"
        : "Vertex Snap (V): 스냅할 다른 파츠가 없습니다 (Esc 취소)";
      return;
    }
    const axisLabel = lockAxis ? ` · ${lockAxis.toUpperCase()} (${sp})` : " · 자유";
    const snapLabel = snapped ? " · 스냅됨" : "";
    hud.textContent = `Vertex Snap${axisLabel}${snapLabel} · X/Y/Z 축 · 놓으면 확정 · 우클릭/Esc 취소`;
  }

  function buildCaches() {
    const src = [];
    for (const i of selectedIndices) {
      const verts = collectPartVertices(parts[i]);
      for (let k = 0; k < verts.length; k++) src.push(verts[k]);
    }
    sourceBaseVerts = new Float32Array(src);
    sourceMovedVerts = new Float32Array(src);
    targetClouds = otherIndices.map((i) => collectPartVertices(parts[i])).filter((v) => v.length >= 3);
  }

  function refreshSourceCloud(delta) {
    if (!active || !sourceBaseVerts?.length) {
      sourceCloud.visible = false;
      return;
    }
    if (delta) {
      for (let i = 0; i < sourceBaseVerts.length; i += 3) {
        sourceMovedVerts[i] = sourceBaseVerts[i] + delta.x;
        sourceMovedVerts[i + 1] = sourceBaseVerts[i + 1] + delta.y;
        sourceMovedVerts[i + 2] = sourceBaseVerts[i + 2] + delta.z;
      }
      setCloudPositions(sourceCloud, sourceMovedVerts);
    } else {
      setCloudPositions(sourceCloud, sourceBaseVerts);
    }
  }

  function seedCursor(clientX, clientY) {
    if (Number.isFinite(clientX) && Number.isFinite(clientY)) cursor.set(clientX, clientY);
  }

  function track(event) {
    cursor.set(event.clientX, event.clientY);
    if (drag && (cursor.x !== drag.x || cursor.y !== drag.y)) drag.moved = true;
    if (active) { pending = true; request(); }
  }

  function scan() {
    const rect = canvas.getBoundingClientRect();
    const x = cursor.x - rect.left;
    const y = cursor.y - rect.top;
    const hw = rect.width * 0.5;
    const hh = rect.height * 0.5;
    if (!Number.isFinite(x) || x < 0 || x > rect.width || y < 0 || y > rect.height) {
      return { found: false, mx: 0, my: 0, point: null, targetPts: [] };
    }
    const cam = view.camera;
    const zUp = !!cam.userData?.zUp;
    cam.updateMatrixWorld();
    const snapR2 = SNAP_RADIUS * SNAP_RADIUS;
    const revealR2 = REVEAL_RADIUS * REVEAL_RADIUS;
    let best = snapR2;
    let bestDepth = Infinity;
    let found = false;
    let mx = 0;
    let my = 0;
    const bestPoint = new THREE.Vector3();
    const targetPts = [];
    const clouds = drag ? targetClouds : [sourceBaseVerts];

    for (const verts of clouds) {
      if (!verts?.length) continue;
      for (let i = 0; i < verts.length; i += 3) {
        const vx = verts[i], vy = verts[i + 1], vz = verts[i + 2];
        displayPoint(tmp.set(vx, vy, vz), zUp).project(cam);
        if (tmp.z < -1 || tmp.z > 1 || tmp.x < -1 || tmp.x > 1 || tmp.y < -1 || tmp.y > 1) continue;
        const sx = hw * (1 + tmp.x);
        const sy = hh * (1 - tmp.y);
        const d2 = (sx - x) * (sx - x) + (sy - y) * (sy - y);
        if (drag && d2 <= revealR2 && targetPts.length < VERTEX_LIMIT * 3) {
          targetPts.push(vx, vy, vz);
        }
        if (d2 > best || (d2 === best && tmp.z >= bestDepth)) continue;
        best = d2;
        bestDepth = tmp.z;
        found = true;
        mx = sx;
        my = sy;
        bestPoint.set(vx, vy, vz);
      }
    }
    return { found, mx, my, point: found ? bestPoint : null, targetPts };
  }

  function freeTargetPoint() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const cam = view.camera;
    const zUp = !!cam.userData?.zUp;
    cam.updateMatrixWorld();
    ndc.set(((cursor.x - rect.left) / rect.width) * 2 - 1, 1 - ((cursor.y - rect.top) / rect.height) * 2);
    raycaster.setFromCamera(ndc, cam);
    displayPoint(anchorDisplay.copy(drag.vertex), zUp);
    cam.getWorldDirection(camNormal).negate();
    dragPlane.setFromNormalAndCoplanarPoint(camNormal, anchorDisplay);
    const hit = raycaster.ray.intersectPlane(dragPlane, tmp);
    if (!hit) return null;
    return displayPoint(hit, zUp).clone();
  }

  function applyDragDelta(delta) {
    drag.delta.copy(delta);
    deltaMatrix.makeTranslation(delta.x, delta.y, delta.z);
    drag.preview.update({ matrix: deltaMatrix });
    view.updateHelpers?.();
    refreshSourceCloud(delta);
  }

  function draw() {
    if (!active || !pending) return;
    pending = false;
    if (drag && !drag.moved && !lockAxis) {
      refreshSourceCloud(drag.delta);
      updateHud();
      return;
    }

    const { found, mx, my, point, targetPts } = scan();
    snapped = Boolean(drag && found);

    if (drag) {
      setCloudPositions(targetCloud, targetPts);
      const basis = getBasisQuat();
      if (found && point) {
        applyDragDelta(computeSnapDelta(drag.vertex, point, lockAxis, basis));
      } else {
        const freePt = freeTargetPoint();
        if (freePt) applyDragDelta(computeSnapDelta(drag.vertex, freePt, lockAxis, basis));
      }
      if (lockAxis) guide.show([lockAxis], drag.vertex, view.camera.far / 2, basis);
      else guide.show([]);
    } else {
      refreshSourceCloud(null);
      targetCloud.visible = false;
      guide.show([]);
    }

    if (marker) {
      if (found) {
        marker.style.transform = `translate(${mx}px,${my}px) translate(-50%,-50%)`;
        marker.style.background = drag ? "#28f5e3" : "#ffce37";
        marker.style.width = drag ? "14px" : "12px";
        marker.style.height = drag ? "14px" : "12px";
      }
      marker.hidden = !found;
    }
    updateHud();
  }

  function start(clientX, clientY) {
    if (!selectedIndices.length || active) return false;
    const target = transformTarget(parts, selection);
    if (!target) return false;
    active = true;
    held = true;
    lockAxis = "";
    snapped = false;
    buildCaches();
    if (!sourceBaseVerts?.length) {
      active = false;
      held = false;
      return false;
    }
    controls.enabled = false;
    canvas.style.cursor = "crosshair";
    seedCursor(clientX, clientY);
    refreshSourceCloud(null);
    pending = true;
    updateHud();
    request();
    return true;
  }

  function key(rawKey) {
    const k = rawKey.toLowerCase();
    if (!Object.hasOwn(axes, k)) return false;
    lockAxis = lockAxis === k ? "" : k;
    pending = true;
    if (drag) drag.moved = true;
    updateHud();
    request();
    return true;
  }

  function begin(event) {
    if (!active || drag) return false;
    track(event);
    draw();
    const { found, point } = scan();
    if (!found || !point) return false;
    const target = transformTarget(parts, selection);
    if (!target) return false;
    drag = {
      vertex: point.clone(),
      delta: new THREE.Vector3(),
      preview: beginPreview(target, objects, cages),
      pointer: event.pointerId,
      x: cursor.x,
      y: cursor.y,
      moved: false
    };
    try { canvas.setPointerCapture?.(event.pointerId); } catch {}
    updateHud();
    request();
    return true;
  }

  function end(cancel = false) {
    let committedDelta = null;
    if (drag) {
      const { preview, pointer, delta } = drag;
      drag = null;
      preview.restore();
      view.updateHelpers?.();
      if (!cancel) committedDelta = delta.clone();
      try { if (canvas.hasPointerCapture?.(pointer)) canvas.releasePointerCapture(pointer); } catch {}
    }
    targetCloud.visible = false;
    guide.show([]);
    lockAxis = "";
    snapped = false;
    if (marker) marker.hidden = true;
    if (!held || cancel) {
      active = false;
      held = false;
      sourceCloud.visible = false;
      controls.enabled = view.active;
      canvas.style.cursor = "";
      if (hud && hud.dataset.mode === "snap") {
        hud.textContent = "";
        delete hud.dataset.mode;
      }
    } else {
      refreshSourceCloud(null);
      pending = true;
      updateHud();
    }
    request();
    return committedDelta;
  }

  function release() {
    held = false;
    if (!drag && active) end(true);
  }

  function finish(event) {
    if (!drag || event.pointerId !== drag.pointer) return null;
    track(event);
    draw();
    const delta = end(false);
    if (!delta) return null;
    const next = applyPartTranslation(parts, selectedIndices, delta);
    return next !== parts ? next : null;
  }

  function dispose() {
    end(true);
    for (const pts of [sourceCloud, targetCloud]) {
      pts.removeFromParent();
      pts.geometry.dispose();
      pts.material.dispose();
    }
  }

  return {
    start,
    key,
    track,
    draw,
    begin,
    release,
    finish,
    cancel: () => end(true),
    dispose,
    get active() { return active; },
    get dragging() { return !!drag; }
  };
}
