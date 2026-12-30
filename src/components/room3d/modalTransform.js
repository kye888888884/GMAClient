import * as THREE from "three";

const rad = THREE.MathUtils.degToRad;
const deg = THREE.MathUtils.radToDeg;
const fmt = (n) => Number(n.toFixed(3)).toString();
const clean = (n) => Math.round(n * 1e6) / 1e6;

const AXIS_COLORS = { x: 0xff5353, y: 0x4cd984, z: 0x5297ff };
const AXIS_VECS = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 1, 0),
  z: new THREE.Vector3(0, 0, 1)
};
const MODE_NAMES = { g: "Grab", r: "Rotate", s: "Scale" };

export function createGuideLines(parent) {
  const lines = {};
  for (const [key, color] of Object.entries(AXIS_COLORS)) {
    const geo = new THREE.BufferGeometry().setFromPoints([
      AXIS_VECS[key].clone().negate(),
      AXIS_VECS[key].clone()
    ]);
    const line = new THREE.Line(
      geo,
      new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity: 0.85 })
    );
    line.visible = false;
    line.renderOrder = 11;
    lines[key] = line;
    parent.add(line);
  }
  return {
    show(keys, pivot, quat, length = 1e4) {
      for (const [key, line] of Object.entries(lines)) {
        line.visible = keys.includes(key);
        if (line.visible) {
          line.position.copy(pivot);
          line.quaternion.copy(quat);
          line.scale.setScalar(length);
        }
      }
    },
    hide() {
      for (const line of Object.values(lines)) line.visible = false;
    },
    dispose() {
      for (const line of Object.values(lines)) {
        line.removeFromParent();
        line.geometry.dispose();
        line.material.dispose();
      }
    }
  };
}

export function createModalTransform({ entries, entry, mode, space, camera, world, rect, startMouse, zUp, can3d }) {
  const sourceEntries = (Array.isArray(entries) && entries.length ? entries : (entry ? [entry] : []))
    .filter((item) => item && !item.layer?.hierarchyFrozen && !item.instance?.frozen && !(mode === "s" && item.cam));
  const primary = sourceEntries[0] ?? entry;
  const items = sourceEntries.map((item) => ({
    entry: item,
    root: item.root,
    cam: item.cam,
    startPos: item.root.position.clone(),
    startQuat: item.root.quaternion.clone(),
    startRot: item.root.rotation.clone(),
    startScale: item.root.scale.clone()
  }));
  const multi = items.length > 1;
  const pivotGm = new THREE.Vector3();
  for (const item of items) pivotGm.add(item.startPos);
  if (items.length) pivotGm.divideScalar(items.length);
  for (const item of items) item.relPos = item.startPos.clone().sub(pivotGm);
  const startQuat = primary.root.quaternion.clone();

  const pivotWorld = pivotGm.clone().applyMatrix4(world.matrixWorld);
  const centerNdc = pivotWorld.clone().project(camera);
  const pivotPx = {
    x: (centerNdc.x + 1) * rect.width * 0.5,
    y: (1 - centerNdc.y) * rect.height * 0.5
  };
  const initialVec = new THREE.Vector2(startMouse.x - pivotPx.x, pivotPx.y - startMouse.y);
  const initialDist = Math.max(8, initialVec.length());

  const worldRight = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  const worldUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  const viewNormal = new THREE.Vector3();
  camera.getWorldDirection(viewNormal).negate();

  // Convert camera basis into GM room space (world's local space).
  // Avoid getWorldQuaternion(): Matrix4.decompose() folds a negative determinant into scale.x,
  // returning a spurious 180° Z rotation for Z-up's scale.y = -1 reflection.
  world.updateMatrixWorld();
  const invWorldMat = world.matrixWorld.clone().invert();
  const worldScaleSign = world.matrixWorld.determinant() < 0 ? -1 : 1;
  const toGmDir = (v) => v.clone().transformDirection(invWorldMat);
  const camRightGm = toGmDir(worldRight);
  const camUpGm = toGmDir(worldUp);
  const camViewGm = toGmDir(viewNormal);

  let distPerPx = 1;
  if (camera.isOrthographicCamera) {
    distPerPx = (camera.top - camera.bottom) / Math.max(0.01, camera.zoom) / Math.max(1, rect.height);
  } else {
    const depth = Math.max(1, Math.abs(camera.position.clone().sub(pivotWorld).dot(viewNormal)));
    distPerPx = (2 * Math.tan(rad(camera.fov * 0.5)) * depth) / Math.max(1, rect.height);
  }

  let axis = "";
  let axisSpace = space;
  let plane = false;
  let input = "";
  let currentMouse = { ...startMouse };

  const basisQuat = () => (axisSpace === "local" ? startQuat : new THREE.Quaternion());
  const axisVec = (key) => AXIS_VECS[key].clone().applyQuaternion(basisQuat()).normalize();

  const hasCam = items.some((item) => item.cam);
  const onlyCam = items.length > 0 && items.every((item) => item.cam);
  function key(rawKey, shift) {
    const k = rawKey.toLowerCase();
    if (Object.hasOwn(AXIS_VECS, k)) {
      // Cameras and non-3D objects restrict invalid axes
      if (mode === "r" && onlyCam && k !== "x" && k !== (zUp ? "z" : "y")) return false;
      if (mode === "r" && !multi && !hasCam && !can3d && k !== "z") return false;
      const nextPlane = mode !== "r" && shift;
      if (axis === k && plane === nextPlane) {
        // Blender-style cycle: primary space -> opposite space -> unlocked
        if (axisSpace === space) {
          axisSpace = space === "local" ? "world" : "local";
        } else {
          axis = "";
          plane = false;
          axisSpace = space;
        }
      } else {
        axis = k;
        plane = nextPlane;
        axisSpace = space;
      }
      return true;
    }
    if (k === "backspace") {
      input = input.slice(0, -1);
      return true;
    }
    if (k === "-") {
      input = input.startsWith("-") ? input.slice(1) : "-" + input;
      return true;
    }
    if (k === "." && !input.includes(".")) {
      input += ".";
      return true;
    }
    if (/^[0-9]$/.test(k)) {
      input += k;
      return true;
    }
    return false;
  }

  function restore() {
    for (const item of items) {
      item.root.position.copy(item.startPos);
      item.root.quaternion.copy(item.startQuat);
      item.root.rotation.copy(item.startRot);
      item.root.scale.copy(item.startScale);
    }
  }

  function numericValue() {
    if (!input || input === "-" || input === "." || input === "-.") return null;
    const n = Number(input);
    return Number.isFinite(n) ? n : null;
  }

  function update(mouse, shift = false) {
    currentMouse = { ...mouse };
    restore();
    const fine = shift ? 0.1 : 1;
    const dx = (currentMouse.x - startMouse.x) * distPerPx * fine;
    const dy = (startMouse.y - currentMouse.y) * distPerPx * fine;
    const num = numericValue();
    const spaceLabel = axisSpace === "local" ? "Local" : "Global";
    const axisLabel = axis ? ` · ${plane ? `Shift+${axis.toUpperCase()}` : axis.toUpperCase()}` : "";
    let hud = `${MODE_NAMES[mode]} (${spaceLabel}${axisLabel})`;
    let guides = [];
    const guideQuat = basisQuat();

    let pivotOut = pivotGm.clone();
    if (mode === "g") {
      const freeDelta = camRightGm.clone().multiplyScalar(dx).addScaledVector(camUpGm, dy);
      const delta = new THREE.Vector3();
      if (axis && !plane) {
        const dir = axisVec(axis);
        const amount = num !== null ? num : freeDelta.dot(dir);
        delta.copy(dir).multiplyScalar(amount);
        guides = [axis];
        hud += `: ${fmt(amount)}`;
      } else if (axis && plane) {
        const n = axisVec(axis);
        const proj = freeDelta.clone().addScaledVector(n, -freeDelta.dot(n));
        if (num !== null) {
          for (const k of ["x", "y", "z"]) {
            if (k !== axis) delta.addScaledVector(axisVec(k), num);
          }
          hud += `: ${fmt(num)}`;
        } else {
          delta.copy(proj);
          hud += `: (${fmt(delta.x)}, ${fmt(delta.y)}, ${fmt(delta.z)})`;
        }
        guides = ["x", "y", "z"].filter((k) => k !== axis);
      } else if (num !== null) {
        delta.copy(camRightGm).multiplyScalar(num);
        hud += `: ${fmt(num)}`;
      } else {
        delta.copy(freeDelta);
        hud += `: (${fmt(delta.x)}, ${fmt(delta.y)}, ${fmt(delta.z)})`;
      }
      for (const item of items) {
        item.root.position.copy(item.startPos).add(delta);
      }
      pivotOut.add(delta);
    } else if (mode === "r") {
      const curVec = new THREE.Vector2(currentMouse.x - pivotPx.x, pivotPx.y - currentMouse.y);
      let angleDeg = 0;
      if (num !== null) {
        angleDeg = num;
      } else if (curVec.lengthSq() > 4 && initialVec.lengthSq() > 4) {
        angleDeg = deg(Math.atan2(
          initialVec.x * curVec.y - initialVec.y * curVec.x,
          initialVec.x * curVec.x + initialVec.y * curVec.y
        )) * fine * worldScaleSign;
      } else {
        angleDeg = (currentMouse.x - startMouse.x) * 0.5 * fine * worldScaleSign;
      }
      let rotAxis = camViewGm.clone();
      if (axis) {
        rotAxis = axisVec(axis);
        guides = [axis];
      } else if (!multi && !can3d && !hasCam) {
        rotAxis = AXIS_VECS.z.clone();
        guides = ["z"];
      }
      const q = new THREE.Quaternion().setFromAxisAngle(rotAxis, rad(angleDeg));
      for (const item of items) {
        if (multi) {
          item.root.position.copy(pivotGm).add(item.relPos.clone().applyQuaternion(q));
        }
        item.root.quaternion.copy(item.startQuat).premultiply(q);
        item.root.rotation.setFromQuaternion(item.root.quaternion, item.cam ? (zUp ? "ZXY" : "YXZ") : "ZXY");
        if (item.cam) {
          item.root.rotation[zUp ? "y" : "z"] = 0;
          item.root.rotation.x = THREE.MathUtils.clamp(item.root.rotation.x, -rad(89.99), rad(89.99));
        }
      }
      hud += `: ${fmt(angleDeg)}°`;
    } else if (mode === "s") {
      const curDist = Math.hypot(currentMouse.x - pivotPx.x, pivotPx.y - currentMouse.y);
      const rawFactor = num !== null ? num : Math.max(0.01, 1 + ((curDist - initialDist) / initialDist) * fine);
      const scaleVec = new THREE.Vector3(1, 1, 1);
      if (axis && !plane) {
        scaleVec[axis] = rawFactor;
        guides = [axis];
      } else if (axis && plane) {
        for (const k of ["x", "y", "z"]) {
          if (k !== axis) scaleVec[k] = rawFactor;
        }
        guides = ["x", "y", "z"].filter((k) => k !== axis);
      } else {
        scaleVec.setScalar(rawFactor);
      }
      const invBasis = guideQuat.clone().invert();
      for (const item of items) {
        if (multi) {
          const relLocal = item.relPos.clone().applyQuaternion(invBasis).multiply(scaleVec).applyQuaternion(guideQuat);
          item.root.position.copy(pivotGm).add(relLocal);
        }
        item.root.scale.copy(item.startScale).multiply(scaleVec);
      }
      hud += `: ${fmt(rawFactor)}×`;
    }

    if (multi) hud += ` · ${items.length}개`;
    if (input) hud += ` [${input}]`;
    return { hud, guides, guideQuat, pivot: pivotOut };
  }

  function buildItemPatch(item) {
    const patch = {};
    const delta = (k, from, to) => {
      if (Math.abs(from - to) > 1e-6) patch[k] = clean(to);
    };
    if (mode === "g") {
      for (const k of ["x", "y", "z"]) delta(k, item.startPos[k], item.root.position[k]);
    } else if (mode === "s") {
      if (multi) {
        for (const k of ["x", "y", "z"]) delta(k, item.startPos[k], item.root.position[k]);
      }
      for (const k of ["X", "Y", "Z"]) delta("scale" + k, item.startScale[k.toLowerCase()], item.root.scale[k.toLowerCase()]);
    } else {
      if (multi) {
        for (const k of ["x", "y", "z"]) delta(k, item.startPos[k], item.root.position[k]);
      }
      if (item.cam) {
        if (zUp) delta("yaw", deg(item.startRot.z), deg(item.root.rotation.z));
        else delta("yaw", -deg(item.startRot.y), -deg(item.root.rotation.y));
        delta("pitch", -deg(item.startRot.x), -deg(item.root.rotation.x));
      } else {
        delta("rotX", -deg(item.startRot.x), -deg(item.root.rotation.x));
        delta("rotY", -deg(item.startRot.y), -deg(item.root.rotation.y));
        delta("rotation", -deg(item.startRot.z), -deg(item.root.rotation.z));
      }
    }
    return patch;
  }

  function buildPatches() {
    const patches = {};
    for (const item of items) {
      const patch = buildItemPatch(item);
      if (Object.keys(patch).length) patches[item.root.name] = patch;
    }
    return patches;
  }

  function buildPatch() {
    return items.length ? buildItemPatch(items[0]) : {};
  }

  return { key, update, restore, buildPatch, buildPatches, entries: items.map((item) => item.entry) };
}
