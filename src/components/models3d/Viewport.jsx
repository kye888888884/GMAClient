import { watchCanvasContext } from "../../utils/canvasContext";
import { useLayoutEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { VertexNormalsHelper } from "three/addons/helpers/VertexNormalsHelper.js";
import { boundsOf, mapping } from "./geometry";
import { spriteTexture } from "./spriteTextures";
import { bindModelControls } from "./modelControls";
import { displayPoint, gmSpace } from "./gmSpace";
import { bindViewportNavigation } from "./viewportNavigation";

function release(object, preserveGeometry = false) {
  object.removeFromParent();
  if (!preserveGeometry) object.geometry?.dispose();
  object.material?.dispose();
}

function createView(host,zUp) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  const canvas = renderer.domElement;
  canvas.tabIndex = -1;
  host.appendChild(canvas);
  const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 100000);
  camera.userData.zUp=zUp;
  camera.up.set(0,zUp?0:1,zUp?1:0);
  camera.position.set(70,zUp?-90:64,zUp?64:90);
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
  function draw() {
    raf = 0;
    if (dead || !active || context.lost) return;
    const { width,height } = sizeRef.current;
    if (!width || !height) return;
    if (dirtySize) {
      const dpr = Math.min(2,window.devicePixelRatio || 1);
      renderer.setDrawingBufferSize(Math.round(width),Math.round(height),dpr);
      camera.aspect = width/height;
      camera.updateProjectionMatrix();
      dirtySize = false;
    }
    view.beforeDraw?.();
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
  controls.addEventListener("change",request);
  function fit() {
    const aspect = Math.max(1,host.clientWidth) / Math.max(1,host.clientHeight);
    const half = THREE.MathUtils.degToRad(camera.fov/2);
    const distance = radius * 1.22 / Math.sin(Math.min(half,Math.atan(Math.tan(half)*aspect)));
    controls.target.copy(center);
    camera.position.set(1,zUp?-1.4:1,zUp?1:1.4).normalize().multiplyScalar(distance).add(center);
    camera.near = Math.max(0.000001,radius/2000);
    camera.far = Math.max(1000,distance*500);
    camera.updateProjectionMatrix();
    controls.update();
    request();
  }
  const view = {
    scene:world, request, fit, textures, controls, camera, canvas, objects:[],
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
      controls.removeEventListener("change",request);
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

export default function Viewport({ active, meshes, name, materials, options, resetRef, spriteVersions, editor, toolRef }) {
  const zUp=editor.runtime?.upAxis==="+Z";
  const host = useRef(null), instance = useRef(null), last = useRef(null);
  const hud = useRef(null);
  const [error,setError] = useState("");
  useLayoutEffect(() => {
    try {
      const view = createView(host.current,zUp);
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
    if (!instance.current || !active || editor.busy || editor.model?.mode!=="block") return;
    return bindModelControls(instance.current,editor,hud.current,toolRef);
  },[zUp,active,editor.busy,editor.model,editor.selection,meshes,options,spriteVersions,toolRef]);
  return <div className="m3-canvas" ref={host}>
    {error && <p role="alert">{error}</p>}
    <output className="m3-hud" ref={hud}/>
    <span className="m3-axes"><b style={{color:"#ff7777"}}>+X</b> <b style={{color:"#6fdb95"}}>{zUp?"−Y Front":"−Y Up"}</b> <b style={{color:"#76abff"}}>{zUp?"+Z Up":"−Z Front"}</b></span>
  </div>;
}
