import { watchCanvasContext } from "../../utils/canvasContext";
import { useLayoutEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { VertexNormalsHelper } from "three/addons/helpers/VertexNormalsHelper.js";
import { boundsOf, mapping } from "./geometry";
import { spriteTexture } from "./spriteTextures";
import { bindModelControls } from "./modelControls";
import MeshActionMenu from "./MeshActionMenu";
import { displayPoint, gmSpace } from "./gmSpace";
import { bindViewportNavigation } from "./viewportNavigation";
import AxisGizmo, { createAxisTransition, OPPOSITE_AXIS } from "../room3d/AxisGizmo";

const rad = THREE.MathUtils.degToRad;

function release(object, preserveGeometry = false) {
  object.removeFromParent();
  if (!preserveGeometry) object.geometry?.dispose();
  object.material?.dispose();
}

function createView(host,zUp,gizmoRef,onProjection) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  const canvas = renderer.domElement;
  canvas.tabIndex = -1;
  host.appendChild(canvas);
  const defaultUp = new THREE.Vector3(0,zUp?0:1,zUp?1:0);
  const persp = new THREE.PerspectiveCamera(42, 1, 0.01, 100000);
  persp.userData.zUp=zUp;
  persp.up.copy(defaultUp);
  persp.position.set(70,zUp?-90:64,zUp?64:90);
  const ortho = new THREE.OrthographicCamera(-1,1,1,-1,-1e6,1e6);
  ortho.userData.zUp=zUp;
  ortho.up.copy(defaultUp);
  let camera = persp;
  let isOrtho = false, orthoAxis = null, orthoHalfHeight = 40, aligning = false;
  const orthoDir = new THREE.Vector3();
  const axisAnim = createAxisTransition(240);
  const controls = new OrbitControls(camera, canvas);
  const unbindNavigation = bindViewportNavigation(controls, canvas);
  const prevent = event=>event.preventDefault();
  canvas.addEventListener("wheel",prevent,{passive:false});
  const scene = new THREE.Scene();
  const world = gmSpace(scene,zUp);
  const textures = new Map();
  const key = new THREE.DirectionalLight(0xfff5df,2.2);
  key.position.set(4,8,5);
  const fill = new THREE.HemisphereLight(0xe0efff,0x899ab2,1.7);
  fill.position.copy(camera.up);
  const axes = new THREE.AxesHelper(1);
  axes.setColors(0xff5555,0x42dd87,0x428bff);
  axes.material.depthTest = false;
  axes.renderOrder = 5;
  const grid = new THREE.GridHelper(64,64,0x596069,0x373d43);
  if (zUp) {grid.rotation.x=Math.PI/2;axes.scale.y=-1;}
  scene.add(axes,grid,key,fill);
  const sizeRef = { current: host.getBoundingClientRect() };
  let raf = 0, active = false, dirtySize = true, dead = false;
  const context = watchCanvasContext(canvas, () => { dirtySize = true; request(); });
  let radius = 24;
  const center = new THREE.Vector3();
  function syncOrthoFrustum() {
    const w = Math.max(1, Math.round(sizeRef.current.width));
    const h = Math.max(1, Math.round(sizeRef.current.height));
    const viewAspect = w / h;
    ortho.left = -orthoHalfHeight * viewAspect;
    ortho.right = orthoHalfHeight * viewAspect;
    ortho.top = orthoHalfHeight;
    ortho.bottom = -orthoHalfHeight;
    ortho.updateProjectionMatrix();
  }
  function emitProjection() {
    onProjection?.({ ortho: isOrtho, axis: orthoAxis });
  }
  function switchToPerspective(dirVec) {
    if (!isOrtho) return;
    const dist = Math.max(0.01, (orthoHalfHeight / Math.max(0.01, ortho.zoom)) / Math.tan(rad(persp.fov / 2)));
    const d = dirVec ? dirVec.clone().normalize() : ortho.position.clone().sub(controls.target).normalize();
    if (d.lengthSq() < 1e-6) d.set(0, 0, 1);
    persp.up.copy(defaultUp);
    persp.position.copy(controls.target).addScaledVector(d, dist);
    persp.lookAt(controls.target);
    camera = persp;
    controls.object = persp;
    isOrtho = false;
    orthoAxis = null;
    ortho.zoom = 1;
    persp.updateProjectionMatrix();
    emitProjection();
  }
  function alignAxis(axisId) {
    const map = {
      "+X": [1, 0, 0], "-X": [-1, 0, 0],
      "+Y": [0, 1, 0], "-Y": [0, -1, 0],
      "+Z": [0, 0, 1], "-Z": [0, 0, -1]
    };
    const nextAxis = (isOrtho && orthoAxis === axisId) ? OPPOSITE_AXIS[axisId] : axisId;
    const raw = map[nextAxis];
    if (!raw) return;
    const viewDir = displayPoint(new THREE.Vector3(raw[0], raw[1], raw[2]), zUp).normalize();
    const curDist = Math.max(0.01, camera.position.distanceTo(controls.target));
    const fromDir = camera.position.clone().sub(controls.target).normalize();
    const fromUp = camera.up.clone().normalize();
    if (!isOrtho) {
      orthoHalfHeight = curDist * Math.tan(rad(persp.fov / 2));
    } else {
      orthoHalfHeight = orthoHalfHeight / Math.max(0.01, ortho.zoom);
    }
    const up = defaultUp.clone();
    if (Math.abs(viewDir.dot(up)) > 0.999) {
      if (zUp) displayPoint(up.set(0, -1, 0), zUp);
      else up.set(0, 0, nextAxis === "+Y" ? -1 : 1);
      up.normalize();
    }
    aligning = true;
    ortho.up.copy(fromUp);
    ortho.position.copy(controls.target).addScaledVector(fromDir, curDist);
    ortho.lookAt(controls.target);
    ortho.zoom = 1;
    orthoDir.copy(viewDir);
    camera = ortho;
    controls.object = ortho;
    isOrtho = true;
    orthoAxis = nextAxis;
    syncOrthoFrustum();
    controls.update();
    aligning = false;
    axisAnim.start({ fromDir, fromUp, toDir: viewDir, toUp: up, dist: curDist, target: controls.target });
    emitProjection();
    request();
  }
  function toggleOrtho() {
    if (isOrtho) {
      aligning = true;
      switchToPerspective();
      controls.update();
      aligning = false;
      request();
      return;
    }
    const viewDir = camera.position.clone().sub(controls.target);
    const curDist = Math.max(0.01, viewDir.length());
    viewDir.normalize();
    orthoHalfHeight = curDist * Math.tan(rad(persp.fov / 2));
    aligning = true;
    ortho.up.copy(camera.up);
    ortho.position.copy(camera.position);
    ortho.quaternion.copy(camera.quaternion);
    ortho.zoom = 1;
    orthoDir.copy(viewDir);
    camera = ortho;
    controls.object = ortho;
    isOrtho = true;
    orthoAxis = null;
    syncOrthoFrustum();
    controls.update();
    aligning = false;
    emitProjection();
    request();
  }
  function draw(now = performance.now()) {
    raf = 0;
    if (dead || !active || context.lost) return;
    const { width,height } = sizeRef.current;
    if (!width || !height) return;
    if (dirtySize) {
      const dpr = Math.min(2,window.devicePixelRatio || 1);
      renderer.setDrawingBufferSize(Math.round(width),Math.round(height),dpr);
      persp.aspect = width/height;
      persp.updateProjectionMatrix();
      syncOrthoFrustum();
      dirtySize = false;
    }
    if (axisAnim.active) {
      const stepState = axisAnim.step(now);
      if (stepState) {
        aligning = true;
        ortho.up.copy(stepState.up);
        ortho.position.copy(stepState.target).addScaledVector(stepState.dir, stepState.dist);
        ortho.lookAt(stepState.target);
        controls.target.copy(stepState.target);
        controls.update();
        aligning = false;
        if (!stepState.done) request();
      }
    }
    view.beforeDraw?.();
    gizmoRef.current?.update(camera.quaternion);
    renderer.render(scene,camera);
  }
  function request() {
    if (active && !dead && !context.lost && !raf) raf = requestAnimationFrame(draw);
  }
  const observer = new ResizeObserver(([entry]) => {
    sizeRef.current = entry.contentRect;
    dirtySize = true;
    request();
  });
  observer.observe(host);
  const onControlChange = () => {
    if (axisAnim.active && !aligning) axisAnim.cancel();
    if (isOrtho && !aligning) {
      const curDir = ortho.position.clone().sub(controls.target).normalize();
      if (curDir.dot(orthoDir) < 0.9999) {
        aligning = true;
        switchToPerspective(curDir);
        controls.update();
        aligning = false;
      }
    }
    request();
  };
  const onControlStart = () => { axisAnim.cancel(); };
  controls.addEventListener("start",onControlStart);
  controls.addEventListener("change",onControlChange);
  function fit() {
    aligning = true;
    switchToPerspective();
    const aspect = Math.max(1,host.clientWidth) / Math.max(1,host.clientHeight);
    const half = THREE.MathUtils.degToRad(persp.fov/2);
    const distance = radius * 1.22 / Math.sin(Math.min(half,Math.atan(Math.tan(half)*aspect)));
    controls.target.copy(center);
    persp.position.set(1,zUp?-1.4:1,zUp?1:1.4).normalize().multiplyScalar(distance).add(center);
    persp.near = Math.max(0.000001,radius/2000);
    persp.far = Math.max(1000,distance*500);
    persp.updateProjectionMatrix();
    controls.update();
    aligning = false;
    request();
  }
  const view = {
    scene:world, request, fit, alignAxis, toggleOrtho, textures, controls, get camera(){ return camera; }, canvas, objects:[],
    mouse:{x:host.clientWidth/2,y:host.clientHeight/2},
    get active(){ return active; },
    enable(value) {
      active = value;
      controls.enabled = value;
      if (value) request();
      else { cancelAnimationFrame(raf); raf = 0; }
    },
    bounds(box,showGrid) {
      radius = Math.max(0.001,box.getSize(new THREE.Vector3()).length()/2 || 24);
      displayPoint(box.getCenter(center),zUp);
      grid.visible = showGrid;
      grid.scale.setScalar(2 ** Math.floor(Math.log2(radius/4)));
      axes.scale.setScalar(radius*0.75);
      return radius;
    },
    dispose() {
      dead = true;
      cancelAnimationFrame(raf);
      controls.removeEventListener("start",onControlStart);
      controls.removeEventListener("change",onControlChange);
      unbindNavigation();
      canvas.removeEventListener("wheel",prevent);
      controls.dispose();
      observer.disconnect();
      release(axes); release(grid);
      textures.forEach(texture=>texture.dispose());
      textures.clear();
      context.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    }
  };
  return view;
}

export default function Viewport({ active, meshes, name, materials, options, resetRef, spriteVersions, editor, toolRef, space="world", controlsPaused=false }) {
  const zUp=editor.runtime?.upAxis==="+Z";
  const host = useRef(null), instance = useRef(null), last = useRef(null);
  const hud = useRef(null), gizmo = useRef(null), marquee = useRef(null), snapMarker = useRef(null), spaceRef = useRef(space);
  spaceRef.current = space;
  const [error,setError] = useState("");
  const [projection,setProjection] = useState({ ortho:false, axis:null });
  const [menu,setMenu] = useState(null);
  useLayoutEffect(() => {
    setProjection({ ortho:false, axis:null });
    try {
      const view = createView(host.current,zUp,gizmo,setProjection);
      instance.current = view;
      resetRef.current = view.fit;
      return () => { view.dispose(); last.current = instance.current = resetRef.current = null; };
    } catch {
      setError("WebGL 2를 시작할 수 없습니다. 브라우저의 하드웨어 가속을 확인하세요.");
    }
  }, [resetRef,zUp]);
  useLayoutEffect(() => {
    instance.current?.enable(active);
    return () => instance.current?.enable(false);
  }, [active,zUp]);
  useLayoutEffect(() => {
    const view = instance.current;
    if (!view) return;
    setError("");
    const box = boundsOf(meshes);
    const radius = view.bounds(box,options.grid);
    const objects = [], helpers = [];
    const used = new Set();
    for (const mesh of meshes) {
      const { spriteName,subimg,texRepeat } = mapping(materials,mesh);
      const Material = options.lit ? THREE.MeshLambertMaterial : THREE.MeshBasicMaterial;
      const material = new Material({ color: spriteName || mesh.geometry.attributes.color ? 0xffffff : 0xa6c6da,
        vertexColors: !!mesh.geometry.attributes.color, side: THREE.DoubleSide, wireframe: options.wireframe, alphaTest: 0.01 });
      if (spriteName) {
        const {key,texture} = spriteTexture(view.textures,spriteName,subimg,texRepeat,
          spriteVersions.get(spriteName)?.mtime,view.request,setError);
        used.add(key);
        material.map = texture;
      }
      const object = new THREE.Mesh(mesh.geometry,material);
      object.userData.ranges = mesh.ranges;
      object.userData.key = mesh.key;
      material.polygonOffset = !!mesh.ranges;
      material.polygonOffsetFactor = 1;
      material.polygonOffsetUnits = 1;
      objects.push(object);
      if (options.normals) helpers.push(new VertexNormalsHelper(object,radius*0.06,0x57e3c3));
    }
    for (const [key,texture] of view.textures) {
      if (used.has(key)) continue;
      texture.dispose();
      view.textures.delete(key);
    }
    const bounds = options.bounds && meshes.length ? new THREE.Box3Helper(box,0xffbd62) : null;
    if (bounds) helpers.push(bounds);
    view.objects = objects;
    view.helpers = helpers;
    view.updateHelpers = () => {
      for (const helper of helpers) {
        if (helper!==bounds) helper.update();
        else {
          box.makeEmpty();
          for (const object of objects) box.union(new THREE.Box3().setFromBufferAttribute(object.geometry.attributes.position));
        }
      }
    };
    for (const object of [...objects,...helpers]) {
      // VertexNormalsHelper writes world-space points itself.
      if (object instanceof VertexNormalsHelper) {
        view.scene.parent.add(object);
        object.update();
      } else view.scene.add(object);
    }
    if (last.current !== name) { last.current = name; view.fit(); }
    view.request();
    return () => {
      objects.forEach(object => release(object,true));
      helpers.forEach(object => release(object));
    };
  }, [zUp,meshes,materials,options,name,spriteVersions]);
  useLayoutEffect(()=>{
    if (!editor.selection?.editing) setMenu(null);
    if (!instance.current || !active || controlsPaused || editor.busy || editor.model?.mode!=="block") { setMenu(null); return; }
    return bindModelControls(instance.current,editor,hud.current,toolRef,spaceRef,setMenu,marquee.current,snapMarker.current);
  },[zUp,active,controlsPaused,editor.busy,editor.model,editor.selection,meshes,options,spriteVersions,toolRef]);
  return <div className="m3-canvas" ref={host}>
    <AxisGizmo
      ref={gizmo}
      zUp={zUp}
      projection={projection}
      onSelectAxis={(axis)=>instance.current?.alignAxis(axis)}
      onToggleOrtho={()=>instance.current?.toggleOrtho()}
    />
    <MeshActionMenu
      menu={menu}
      selection={editor.selection}
      onClose={()=>setMenu(null)}
      onAction={(type,payload)=>{ setMenu(null); toolRef.current?.(type,payload); }}
    />
    {error && <p role="alert">{error}</p>}
    <div className="m3-marquee" ref={marquee} hidden/>
    <div className="m3-snap-marker" ref={snapMarker} hidden/>
    <output className="m3-hud" ref={hud}/>
    <span className="m3-axes"><b style={{color:"#ff7777"}}>+X</b> <b style={{color:"#6fdb95"}}>{zUp?"−Y Front":"−Y Up"}</b> <b style={{color:"#76abff"}}>{zUp?"+Z Up":"−Z Front"}</b></span>
  </div>;
}
