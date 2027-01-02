import { hasEditingFocus } from "../../utils/editorKeys";
import { watchCanvasContext } from "../../utils/canvasContext";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { PROP, isCamera, isSpatial, valuesOf, visitBounds } from "./instances";
import { colliderOverlays, frustum, makeFloor, roomGrid, sceneAssets } from "./sceneAssets";
import { createAssetPlanes, isFlatInstance } from "./assetPlanes";
import { displayPoint, gmSpace } from "../models3d/gmSpace";
import { bindViewportNavigation } from "../models3d/viewportNavigation";
import { createVertexSnap } from "./vertexSnap";
import { createGuideLines, createModalTransform } from "./modalTransform";
import { createAxisTransition, OPPOSITE_AXIS } from "./AxisGizmo";
import { boxMatchesMarquee } from "./boxSelect";
import { alignOriginToSurface, transformBounds } from "./surfacePlacement";

const rad=THREE.MathUtils.degToRad, deg=THREE.MathUtils.radToDeg;
const clean=n=>Math.round(n*1e6)/1e6;
const FLY_CODE_MAP={
  KeyW:"w",KeyA:"a",KeyS:"s",KeyD:"d",KeyQ:"q",KeyE:"e",
  Space:"space",ShiftLeft:"shift",ShiftRight:"shift"
};
const FLY_KEY_TO_CODE={
  w:"KeyW",a:"KeyA",s:"KeyS",d:"KeyD",q:"KeyQ",e:"KeyE",
  " ":"Space",shift:"ShiftLeft"
};
function flyTokenOf(event) {
  if (Object.hasOwn(FLY_CODE_MAP,event.code)) return event.code;
  const k=event.key.toLowerCase();
  return Object.hasOwn(FLY_KEY_TO_CODE,k) ? FLY_KEY_TO_CODE[k] : "";
}
function applyBoxTileUv(holder, sx, sy, sz, tileSize) {
  const inv = 1 / Math.max(1, tileSize);
  const owned = [];
  holder.traverse(node => {
    if (!node.isMesh || !node.geometry?.attributes?.position || !node.geometry?.attributes?.normal || !node.geometry?.attributes?.uv) return;
    const geo = node.geometry.clone();
    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;
    const uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i) * sx;
      const py = pos.getY(i) * sy;
      const pz = pos.getZ(i) * sz;
      const nx = Math.abs(norm.getX(i));
      const ny = Math.abs(norm.getY(i));
      const nz = Math.abs(norm.getZ(i));
      if (nz >= nx && nz >= ny) uv.setXY(i, px * inv, py * inv);
      else if (nx >= ny) uv.setXY(i, py * inv, pz * inv);
      else uv.setXY(i, px * inv, pz * inv);
    }
    uv.needsUpdate = true;
    node.geometry = geo;
    owned.push(geo);
    if (node.material?.map) {
      const mat = node.material.clone();
      const map = mat.map.clone();
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.needsUpdate = true;
      mat.map = map;
      node.material = mat;
      owned.push(mat, map);
    }
  });
  return owned;
}
function disposeOwned(entry) {
  if (!entry?.tileOwned) return;
  for (const res of entry.tileOwned) res.dispose?.();
  entry.tileOwned = null;
}
function release(obj) {
  obj?.removeFromParent();
  obj?.geometry.dispose();
  obj?.material.dispose();
}

export function createScene(host,props,setMode,report,hud,marker,gizmoRef,onProjection,marqueeEl) {
  const renderer=new THREE.WebGLRenderer({antialias:true});
  const canvas=renderer.domElement;
  canvas.style.cssText="display:block;width:100%;height:100%;touch-action:none";
  host.appendChild(canvas);
  const scene=new THREE.Scene();
  const zUp=props.current.draft.upAxis==="+Z";
  const convert=v=>displayPoint(v,zUp);
  const world=gmSpace(scene,zUp);
  // Room pixels map to (x,y,0) on XY or (x,0,-y) on XZ.
  const surface=new THREE.Group();
  world.add(surface);
  const overlays=colliderOverlays(world);
  scene.background=new THREE.Color(0x191e23);
  const persp=new THREE.PerspectiveCamera(45,1,0.1,1e6);
  const ortho=new THREE.OrthographicCamera(-1,1,1,-1,-1e6,1e6);
  const game=new THREE.PerspectiveCamera();
  const defaultUp=new THREE.Vector3(0,zUp?0:1,zUp?1:0);
  persp.up.copy(defaultUp);
  ortho.up.copy(defaultUp);
  game.up.copy(defaultUp);
  let camera=persp;
  const cameraRef={current:persp};
  let isOrtho=false, orthoAxis=null, orthoHalfHeight=320, aligning=false;
  const orthoDir=new THREE.Vector3();
  const axisAnim=createAxisTransition(240);
  const transform=new TransformControls(camera,canvas);
  transform.setSize(0.78);
  const orbit=new OrbitControls(camera,canvas);
  const unbindNavigation=bindViewportNavigation(orbit,canvas);
  const axes=new THREE.AxesHelper(64);
  axes.setColors(0xff4646,0x48e97b,0x388aff);
  const light=new THREE.DirectionalLight(0xfff6e8,2);
  light.position.set(3,4,6);
  const highlights=new Map();
  const mappedBoxWire=new THREE.Mesh(
    new THREE.BoxGeometry(32,32,32),
    new THREE.MeshBasicMaterial({wireframe:true,color:0xffa86a,transparent:true,opacity:0.75})
  );
  mappedBoxWire.userData.noPlacementHit=true;
  const ghostGroup=new THREE.Group();
  ghostGroup.visible=false;
  ghostGroup.renderOrder=3;
  const ghostVisual=new THREE.Group();
  ghostGroup.add(ghostVisual);
  const ghostWireGeo=new THREE.EdgesGeometry(new THREE.BoxGeometry(1,1,1));
  const ghostWireMat=new THREE.LineBasicMaterial({color:0x69f5ba,transparent:true,opacity:0.9,depthWrite:false});
  const ghostWire=new THREE.LineSegments(ghostWireGeo,ghostWireMat);
  ghostWire.userData.noPlacementHit=true;
  ghostGroup.add(ghostWire);
  const ghostAnchorGeo=new THREE.RingGeometry(0.6,1.0,24);
  const ghostAnchorMat=new THREE.MeshBasicMaterial({color:0x69f5ba,side:THREE.DoubleSide,transparent:true,opacity:0.85,depthTest:false,depthWrite:false});
  const ghostAnchor=new THREE.Mesh(ghostAnchorGeo,ghostAnchorMat);
  ghostAnchor.visible=false;
  ghostAnchor.renderOrder=4;
  world.add(ghostGroup,ghostAnchor);
  let ghostStamp="", ghostBounds=[-16,-16,-16,16,16,16], ghostOwned=[], ghostSpec=null;
  if (zUp) axes.scale.y=-1;
  scene.add(axes,light,new THREE.AmbientLight(0xffffff,1.4),transform.getHelper());
  const entries=new Map(), fly=new Set(), ray=new THREE.Raycaster();
  const guides=createGuideLines(world);
  const snap=createVertexSnap({
    canvas,cameraRef,world,entries,hud,marker,
    updateVisual:overlays.transform,
    guides,
    getSpace:()=>props.current.space,
    request
  });
  const lastMouse={x:0,y:0};
  let hasMouse=false;
  const ground=new THREE.Plane();
  let horizontal;
  const assets=sceneAssets(request,report);
  const assetPlanes=createAssetPlanes(world);
  const sizeRef={current:host.getBoundingClientRect()};
  let active=false,dead=false,preview=false,blocked=false,dirtySize=true;
  let frame=0,flyTime=0,ctrlDown=false,ctrlShiftTimer=0,rightDown=false,press=null,marquee=null,drag=null,modal=null;
  let floor,grid,lastGrid,extent="",gameEntry,selected,selectedEntries=[];
  const direction=new THREE.Vector3(),flyForward=new THREE.Vector3(),flyRight=new THREE.Vector3(),flyDesired=new THREE.Vector3(),flyVelocity=new THREE.Vector3(),flyStep=new THREE.Vector3();
  function isFlyActive(name) {
    for (const code of fly) if (FLY_CODE_MAP[code]===name) return true;
    return false;
  }
  function cancelCtrlShift() {
    if (ctrlShiftTimer) {window.clearTimeout(ctrlShiftTimer);ctrlShiftTimer=0;}
  }
  function resetFlyMotion() {
    flyVelocity.set(0,0,0);
    flyTime=0;
  }
  function canScaleSelected() {
    return selectedEntries.some(e=>!e.cam && !e.layer?.hierarchyFrozen && !e.instance?.frozen);
  }
  function hideMarquee() {
    if (marqueeEl) marqueeEl.hidden=true;
  }
  function drawMarquee() {
    if (!marqueeEl || !marquee) { hideMarquee(); return; }
    const left=Math.min(marquee.startX,marquee.endX);
    const top=Math.min(marquee.startY,marquee.endY);
    const w=Math.abs(marquee.endX-marquee.startX);
    const h=Math.abs(marquee.endY-marquee.startY);
    const crossing=marquee.endX<marquee.startX;
    marqueeEl.hidden=false;
    marqueeEl.style.left=`${left}px`;
    marqueeEl.style.top=`${top}px`;
    marqueeEl.style.width=`${w}px`;
    marqueeEl.style.height=`${h}px`;
    marqueeEl.style.border=crossing?"1.5px dashed #4ade80":"1.5px solid #38bdf8";
    marqueeEl.style.background=crossing?"rgba(74, 222, 128, 0.12)":"rgba(56, 189, 248, 0.12)";
  }
  function cancelMarquee() {
    if (marquee) {
      const pid=marquee.pointerId;
      marquee=null;
      try { if (canvas.hasPointerCapture?.(pid)) canvas.releasePointerCapture(pid); } catch {}
    }
    hideMarquee();
  }
  function syncHighlights(p) {
    const show=!preview && !p.placement;
    const activeNames=new Set(show ? selectedEntries.map(e=>e.instance.name) : []);
    for (const [name,helper] of highlights) {
      if (!activeNames.has(name)) {
        release(helper);
        highlights.delete(name);
      }
    }
    if (!show) return;
    const primaryName=selected?.instance?.name;
    for (const entry of selectedEntries) {
      const name=entry.instance.name;
      let helper=highlights.get(name);
      if (!helper) {
        helper=new THREE.BoxHelper(entry.visual,0x69f5ba);
        helper.material.transparent=true;
        scene.add(helper);
        highlights.set(name,helper);
      }
      const isPrimary=name===primaryName;
      helper.visible=true;
      helper.material.color.set(p.colliders?0xffc365:0x69f5ba);
      helper.material.opacity=entry?.overlay?.box ? 0.3 : (isPrimary ? 1 : 0.72);
      helper.setFromObject(entry.visual);
    }
  }
  let width,height,aspect,originSet=false,versions=new Map(),spriteMeta=new Map(),previousSprites,objectSprites=new Map(),objectMap=new Map(),previousObjects;
  const observer=new ResizeObserver(([entry])=>{
    sizeRef.current=entry.contentRect;
    dirtySize=true;
    request();
  });
  const context=watchCanvasContext(canvas,()=>{dirtySize=true;request();},stopInput);
  observer.observe(host);
  function request() {
    if (!dead && active && !context.lost && !frame) frame=requestAnimationFrame(draw);
  }
  function saveCamera() {
    if (active && !preview && !dead) props.current.onCamera({
      pos:convert(camera.position.clone()).toArray(),target:convert(orbit.target.clone()).toArray(),basis:"gm"
    });
  }
  function syncOrthoFrustum() {
    const w=Math.max(1,Math.round(sizeRef.current.width));
    const h=Math.max(1,Math.round(sizeRef.current.height));
    const viewAspect=w/h;
    ortho.left=-orthoHalfHeight*viewAspect;
    ortho.right=orthoHalfHeight*viewAspect;
    ortho.top=orthoHalfHeight;
    ortho.bottom=-orthoHalfHeight;
    ortho.updateProjectionMatrix();
  }
  function emitProjection() {
    onProjection?.({ortho:isOrtho,axis:orthoAxis});
  }
  function switchToPerspective(dirVec) {
    if (!isOrtho) return;
    const dist=Math.max(1,(orthoHalfHeight/Math.max(0.01,ortho.zoom))/Math.tan(rad(persp.fov/2)));
    const d=dirVec ? dirVec.clone().normalize() : ortho.position.clone().sub(orbit.target).normalize();
    if (d.lengthSq()<1e-6) d.set(0,0,1);
    persp.up.copy(defaultUp);
    persp.position.copy(orbit.target).addScaledVector(d,dist);
    persp.lookAt(orbit.target);
    camera=persp;
    cameraRef.current=persp;
    orbit.object=persp;
    transform.camera=persp;
    isOrtho=false;
    orthoAxis=null;
    ortho.zoom=1;
    persp.updateProjectionMatrix();
    emitProjection();
  }
  function alignAxis(axisId) {
    if (preview) return;
    resetFlyMotion();
    const map={
      "+X":[1,0,0],"-X":[-1,0,0],
      "+Y":[0,1,0],"-Y":[0,-1,0],
      "+Z":[0,0,1],"-Z":[0,0,-1]
    };
    const nextAxis=(isOrtho && orthoAxis===axisId) ? OPPOSITE_AXIS[axisId] : axisId;
    const raw=map[nextAxis];
    if (!raw) return;
    const viewDir=convert(new THREE.Vector3(raw[0],raw[1],raw[2])).normalize();
    const curDist=Math.max(1,camera.position.distanceTo(orbit.target));
    const fromDir=camera.position.clone().sub(orbit.target).normalize();
    const fromUp=camera.up.clone().normalize();
    if (!isOrtho) {
      orthoHalfHeight=curDist*Math.tan(rad(persp.fov/2));
    } else {
      orthoHalfHeight=orthoHalfHeight/Math.max(0.01,ortho.zoom);
    }
    const up=defaultUp.clone();
    if (Math.abs(viewDir.dot(up))>0.999) {
      if (zUp) convert(up.set(0,-1,0));
      else up.set(0,0,nextAxis==="+Y"?-1:1);
      up.normalize();
    }
    aligning=true;
    ortho.up.copy(fromUp);
    ortho.position.copy(orbit.target).addScaledVector(fromDir,curDist);
    ortho.lookAt(orbit.target);
    ortho.zoom=1;
    orthoDir.copy(viewDir);
    camera=ortho;
    cameraRef.current=ortho;
    orbit.object=ortho;
    transform.camera=ortho;
    isOrtho=true;
    orthoAxis=nextAxis;
    syncOrthoFrustum();
    orbit.update();
    aligning=false;
    axisAnim.start({ fromDir, fromUp, toDir: viewDir, toUp: up, dist: curDist, target: orbit.target });
    emitProjection();
    request();
  }
  function toggleOrtho() {
    if (preview) return;
    resetFlyMotion();
    if (isOrtho) {
      aligning=true;
      switchToPerspective();
      orbit.update();
      aligning=false;
      request();
      return;
    }
    const viewDir=camera.position.clone().sub(orbit.target);
    const curDist=Math.max(1,viewDir.length());
    viewDir.normalize();
    orthoHalfHeight=curDist*Math.tan(rad(persp.fov/2));
    aligning=true;
    ortho.up.copy(camera.up);
    ortho.position.copy(camera.position);
    ortho.quaternion.copy(camera.quaternion);
    ortho.zoom=1;
    orthoDir.copy(viewDir);
    camera=ortho;
    cameraRef.current=ortho;
    orbit.object=ortho;
    transform.camera=ortho;
    isOrtho=true;
    orthoAxis=null;
    syncOrthoFrustum();
    orbit.update();
    aligning=false;
    emitProjection();
    request();
  }
  function draw(time) {
    frame=0;
    if (!active || dead || context.lost) return;
    const w=Math.round(sizeRef.current.width),h=Math.round(sizeRef.current.height);
    if (!w || !h) return;
    // Coalesce sprite loads and layer edits into at most one repaint per frame.
    assetPlanes.update(props.current,objectMap,width,height);
    if (dirtySize) {
      renderer.setDrawingBufferSize(w,h,Math.min(window.devicePixelRatio||1,2));
      persp.aspect=w/h;
      persp.updateProjectionMatrix();
      syncOrthoFrustum();
      dirtySize=false;
    }
    if (axisAnim.active) {
      const stepState=axisAnim.step(time);
      if (stepState) {
        aligning=true;
        ortho.up.copy(stepState.up);
        ortho.position.copy(stepState.target).addScaledVector(stepState.dir,stepState.dist);
        ortho.lookAt(stepState.target);
        orbit.target.copy(stepState.target);
        orbit.update();
        aligning=false;
        if (!stepState.done) request();
      }
    }
    const canFly=!!props.current.easyMove && !preview && !blocked && !modal && !snap.source && !drag;
    if (!canFly) {
      resetFlyMotion();
    } else {
      const fwd=Number(isFlyActive("w"))-Number(isFlyActive("s"));
      const strafe=Number(isFlyActive("d"))-Number(isFlyActive("a"));
      const vert=Number(isFlyActive("space") || (rightDown && isFlyActive("e")))
        -Number(isFlyActive("shift") || (rightDown && isFlyActive("q")));
      const hasInput=fwd!==0 || strafe!==0 || vert!==0;
      if (hasInput || flyVelocity.lengthSq()>0) {
        const dt=flyTime ? Math.min(0.05,Math.max(0.001,(time-flyTime)/1000)) : (1/60);
        flyTime=time;
        if (hasInput) {
          camera.updateMatrixWorld();
          flyRight.setFromMatrixColumn(camera.matrixWorld,0);
          flyRight.addScaledVector(defaultUp,-flyRight.dot(defaultUp));
          if (flyRight.lengthSq()<1e-6) flyRight.set(1,0,0);
          else flyRight.normalize();
          flyForward.crossVectors(defaultUp,flyRight).normalize();
          flyDesired.set(0,0,0)
            .addScaledVector(flyForward,fwd)
            .addScaledVector(flyRight,strafe)
            .addScaledVector(defaultUp,vert);
          if (flyDesired.lengthSq()>0) flyDesired.normalize();
          const baseSpeed=Math.max(40,orbit.getDistance()*0.85);
          flyDesired.multiplyScalar(baseSpeed*(ctrlDown?10:1));
        } else {
          flyDesired.set(0,0,0);
        }
        const blend=1-Math.exp(-(hasInput?12:10)*dt);
        flyVelocity.lerp(flyDesired,blend);
        if (!hasInput && flyVelocity.lengthSq()<0.01) {
          resetFlyMotion();
        } else {
          flyStep.copy(flyVelocity).multiplyScalar(dt);
          camera.position.add(flyStep);
          orbit.target.add(flyStep);
          axisAnim.cancel();
          orbit.update();
          request();
        }
      } else {
        flyTime=0;
      }
    }
    snap.draw();
    for (const [name,helper] of highlights) {
      const entry=entries.get(name);
      if (helper.visible && entry) helper.setFromObject(entry.visual);
    }
    if (preview && gameEntry) {
      const entry=gameEntry, values=entry.values;
      convert(game.position.copy(entry.root.position));
      convert(direction.set(0,zUp?-1:0,zUp?0:-1).applyQuaternion(entry.root.quaternion));
      game.lookAt(direction.add(game.position));
      game.fov=THREE.MathUtils.clamp(values.fov,1,179);
      game.aspect=aspect;
      game.near=Math.max(0.001,values.znear);
      game.far=Math.max(game.near+0.001,values.zfar);
      game.updateProjectionMatrix();
      const vw=Math.min(w,h*aspect),vh=vw/aspect;
      renderer.setViewport((w-vw)/2,(h-vh)/2,vw,vh);
      renderer.render(scene,game);
      renderer.setViewport(0,0,w,h);
    } else {
      renderer.render(scene,camera);
      gizmoRef?.current?.update(camera.quaternion);
    }
  }
  function fit(target) {
    resetFlyMotion();
    const box=new THREE.Box3();
    if (target) {
      if (Array.isArray(target)) {
        for (const obj of target) box.expandByObject(obj);
      } else {
        box.setFromObject(target);
      }
    } else {
      // Include the floor and every visible placement, even while meshes are loading.
      const p=props.current,point=new THREE.Vector3();
      const add=(x,y,z)=>box.expandByPoint(convert(point.set(x,y,z)));
      add(0,0,0);
      add(width,horizontal?0:height,horizontal?-height:0);
      assetPlanes.update(p,objectMap,width,height);
      assetPlanes.includeBounds(add);
      for (const layer of p.draft.layers) {
        if (layer.visible===false) continue;
        for (const i of layer.instances??[]) {
          if (p.show2d && isFlatInstance(i,objectMap,p.objectMappings)) continue;
          if (isSpatial(i,objectMap)) visitBounds(i,p.models,add,zUp,objectMap);
          else if (p.draft.layer3dNames.includes(layer.name) || p.objectMappings?.[i.objectId?.name]?.model) {
            const extra=p.draft.instanceTransforms?.[i.name];
            add(i.x,i.y,Number.isFinite(Number(extra?.z))?Number(extra.z):0);
          }
        }
      }
    }
    const center=box.getCenter(new THREE.Vector3()),size=box.getSize(new THREE.Vector3());
    const ratio=Math.max(0.01,host.clientWidth/Math.max(host.clientHeight,1));
    const alongFloor=ratio>1 && (zUp ? !horizontal && size.y>size.x*1.25 : horizontal && size.z>size.x*1.25);
    const back=new THREE.Vector3();
    if (zUp) back.set(...(alongFloor ? [-1.4,-0.35,1.25] : [0.35,-1.4,1.25]));
    else back.set(...(alongFloor ? [-1.4,1.25,-0.35] : [0.35,horizontal?1.25:0.4,1.4]));
    back.normalize();
    const right=new THREE.Vector3().crossVectors(camera.up,back).normalize();
    const up=new THREE.Vector3().crossVectors(back,right);
    const tangent=Math.tan(rad(persp.fov/2));
    const corner=new THREE.Vector3();
    let distance=20;
    for(let n=0;n<8;n++){
      corner.set(n&1?size.x:-size.x,n&2?size.y:-size.y,n&4?size.z:-size.z).multiplyScalar(0.5);
      const extent=Math.max(Math.abs(corner.dot(right))/ratio,Math.abs(corner.dot(up)));
      distance=Math.max(distance,corner.dot(back)+Math.max(1,1.12*extent/tangent));
    }
    orbit.target.copy(center);
    camera.position.copy(back).multiplyScalar(distance).add(center);
    if (isOrtho) {
      orthoHalfHeight=distance*Math.tan(rad(persp.fov/2));
      ortho.zoom=1;
      orthoDir.copy(back);
      syncOrthoFrustum();
    }
    orbit.update();
    request();
  }
  function disposeGhostOwned() {
    for (const res of ghostOwned) res?.dispose?.();
    ghostOwned=[];
  }
  function clearPlaceHud() {
    if (hud && hud.dataset.mode==="place") {
      hud.hidden=true;
      hud.textContent="";
      delete hud.dataset.mode;
    }
  }
  function hideGhost() {
    ghostGroup.visible=false;
    ghostAnchor.visible=false;
    clearPlaceHud();
  }
  function applyGhostStyle(target) {
    disposeGhostOwned();
    target.traverse(node=>{
      if (!node.isMesh || !node.material) return;
      const mat=Array.isArray(node.material) ? node.material.map(m=>m.clone()) : node.material.clone();
      const list=Array.isArray(mat) ? mat : [mat];
      for (const m of list) {
        m.transparent=true;
        m.opacity=0.58;
        m.depthWrite=false;
        ghostOwned.push(m);
      }
      node.material=mat;
      node.renderOrder=3;
    });
  }
  function updateGhostWire(bounds) {
    const cx=(bounds[0]+bounds[3])*0.5;
    const cy=(bounds[1]+bounds[4])*0.5;
    const cz=(bounds[2]+bounds[5])*0.5;
    const sx=Math.max(0.5,bounds[3]-bounds[0]);
    const sy=Math.max(0.5,bounds[4]-bounds[1]);
    const sz=Math.max(0.5,bounds[5]-bounds[2]);
    ghostWire.position.set(cx,cy,cz);
    ghostWire.scale.set(sx,sy,sz);
  }
  function syncGhostSpec(p) {
    if (!p.placement || preview || blocked) {
      ghostSpec=null;
      if (ghostStamp) {
        ghostStamp="";
        disposeGhostOwned();
        ghostVisual.clear();
        ghostVisual.userData.resource=null;
      }
      hideGhost();
      return;
    }
    const cam=!!p.placement.camera;
    const objName=p.placement.object || "";
    const objMeta=objName ? objectMap.get(objName) : null;
    const is3dObj=!!objMeta?.is3dProp;
    const defaults=is3dObj ? objMeta.model3dDefaults : null;
    const mapped=!cam && objName && !is3dObj ? p.objectMappings?.[objName] : null;
    const modelName=cam ? "" : (p.placement.model || defaults?.model || mapped?.model || "");
    const model=modelName ? p.models.get(modelName) : null;
    const spriteName=!cam && !model && objName ? (objectSprites.get(objName) || "") : "";
    const mappedSpriteName=mapped?.model ? (objectSprites.get(objName) || "") : spriteName;
    const sprInfo=mappedSpriteName ? spriteMeta.get(mappedSpriteName) : null;
    let boxInfo=null;
    if (!cam && objName && sprInfo && sprInfo.width>0 && sprInfo.height>0) {
      const w=Number(sprInfo.width), h=Number(sprInfo.height);
      const ox=Number(sprInfo.origin?.x ?? w/2), oy=Number(sprInfo.origin?.y ?? h/2);
      boxInfo=zUp
        ? {w,h,d:32,cx:w/2-ox,cy:h/2-oy,cz:0}
        : {w,h:32,d:h,cx:w/2-ox,cy:0,cz:h/2-oy};
    }
    const boxKey=boxInfo ? `${boxInfo.w}x${boxInfo.h}x${boxInfo.d}@${boxInfo.cx},${boxInfo.cy},${boxInfo.cz}` : "";
    const mapKey=mapped ? [
      mapped.model, mapped.offsetX??0, mapped.offsetY??0, mapped.offsetZ??0,
      mapped.rotX??0, mapped.rotY??0, mapped.rotZ??0,
      mapped.scaleX??1, mapped.scaleY??1, mapped.scaleZ??1
    ].join(",") : "";
    const defKey=defaults ? [defaults.rotX??0, defaults.rotY??0, defaults.scaleZ??1].join(",") : "";
    const modelVer=model?.version??model?.build?.mtimeMs??"missing";
    const spriteVer=spriteName ? (versions.get(spriteName)??0) : "";
    const boundsKey=(model?.bounds ?? []).join(",");
    const stamp=`${cam?1:0}|${objName}|${modelName}:${modelVer}|${boundsKey}|m:${mapKey}|d:${defKey}|s:${spriteName}:${spriteVer}|b:${boxKey}`;
    ghostSpec={cam,bounds:[-16,-16,-16,16,16,16]};
    if (stamp!==ghostStamp) {
      ghostStamp=stamp;
      disposeGhostOwned();
      ghostVisual.clear();
      ghostVisual.userData.resource=null;
      ghostVisual.position.set(0,0,0);
      ghostVisual.rotation.set(0,0,0);
      ghostVisual.scale.set(1,1,1);
      if (cam) {
        const body=assets.cameraBody.clone();
        if (zUp) body.rotation.x=-Math.PI/2;
        ghostVisual.add(body);
        applyGhostStyle(ghostVisual);
        ghostBounds=[-9,-9,-7,9,9,7];
      } else if (mapped?.model && model) {
        const holder=new THREE.Group();
        holder.position.set(Number(mapped.offsetX)||0,Number(mapped.offsetY)||0,Number(mapped.offsetZ)||0);
        holder.rotation.set(-rad(Number(mapped.rotX)||0),-rad(Number(mapped.rotY)||0),-rad(Number(mapped.rotZ)||0),"ZXY");
        holder.scale.set(Number(mapped.scaleX)||1,Number(mapped.scaleY)||1,Number(mapped.scaleZ)||1);
        holder.updateMatrix();
        ghostVisual.add(holder);
        const raw=model.bounds ?? [-16,-16,-16,16,16,16];
        ghostBounds=transformBounds(raw,holder.matrix.elements);
        assets.attach(holder,model,versions,()=>{
          if (ghostStamp===stamp) { applyGhostStyle(holder); request(); }
        },false);
        applyGhostStyle(holder);
      } else {
        if (defaults) {
          ghostVisual.rotation.set(-rad(Number(defaults.rotX)||0),-rad(Number(defaults.rotY)||0),0,"ZXY");
          ghostVisual.scale.set(1,1,Number(defaults.scaleZ)||1);
          ghostVisual.updateMatrix();
        }
        if (model) {
          const raw=model.bounds ?? [-16,-16,-16,16,16,16];
          ghostBounds=defaults ? transformBounds(raw,ghostVisual.matrix.elements) : raw.slice();
        } else if (boxInfo) {
          ghostBounds=[
            boxInfo.cx-boxInfo.w*0.5, boxInfo.cy-boxInfo.h*0.5, boxInfo.cz-boxInfo.d*0.5,
            boxInfo.cx+boxInfo.w*0.5, boxInfo.cy+boxInfo.h*0.5, boxInfo.cz+boxInfo.d*0.5
          ];
        } else {
          ghostBounds=[-16,-16,-16,16,16,16];
        }
        assets.attach(ghostVisual,model,versions,()=>{
          if (ghostStamp===stamp) { applyGhostStyle(ghostVisual); request(); }
        },false,spriteName,boxInfo);
        applyGhostStyle(ghostVisual);
      }
      updateGhostWire(ghostBounds);
    }
    ghostSpec.bounds=ghostBounds;
    if (hasMouse) refreshGhostFromLastMouse(p);
  }
  const _nMat=new THREE.Matrix3(), _nDisp=new THREE.Vector3(), _nGM=new THREE.Vector3(), _anchorZ=new THREE.Vector3(0,0,1), _anchorQ=new THREE.Quaternion();
  function raycastPlacement(clientX, clientY, p) {
    const rect=canvas.getBoundingClientRect();
    if (!rect.width || !rect.height || !ghostSpec) return null;
    camera.updateMatrixWorld();
    ray.setFromCamera({x:(clientX-rect.left)/rect.width*2-1,y:1-(clientY-rect.top)/rect.height*2},camera);
    const pickable=[];
    for (const entry of entries.values()) {
      if (entry.cam || !entry.root.visible || entry.layer?.visible===false) continue;
      pickable.push(entry.visual);
    }
    const doSnap=!!(p.snap && !free);
    const hits=ray.intersectObjects(pickable,true);
    const meshHit=hits.find(h=>h.object?.isMesh && !h.object.userData?.noPlacementHit && h.face?.normal);
    if (meshHit) {
      _nMat.getNormalMatrix(meshHit.object.matrixWorld);
      _nDisp.copy(meshHit.face.normal).applyMatrix3(_nMat).normalize();
      if (_nDisp.dot(ray.ray.direction)>0) _nDisp.negate();
      const hitGM=convert(meshHit.point.clone());
      const normalGM=convert(_nGM.copy(_nDisp)).normalize();
      const origin=alignOriginToSurface(hitGM,normalGM,ghostBounds,p.grid,doSnap);
      return {...origin,hitGM,normalGM:normalGM.clone(),hitSurface:true};
    }
    const gHit=ray.ray.intersectPlane(ground,new THREE.Vector3());
    if (!gHit) return null;
    const hitGM=convert(gHit);
    const row=horizontal ? -hitGM.z : hitGM.y;
    if (hitGM.x<0 || hitGM.x>width || row<0 || row>height) return null;
    _nDisp.copy(ground.normal);
    if (_nDisp.dot(ray.ray.direction)>0) _nDisp.negate();
    const normalGM=convert(_nGM.copy(_nDisp)).normalize();
    if (ghostSpec.cam) {
      const gx=Math.max(1,Number(p.grid?.gridX)||16);
      const gy=Math.max(1,Number(p.grid?.gridY)||16);
      const x=doSnap ? Math.round(hitGM.x/gx)*gx : clean(hitGM.x);
      const y=horizontal ? 0 : (doSnap ? Math.round(hitGM.y/gy)*gy : clean(hitGM.y));
      const z=horizontal ? (doSnap ? Math.round(hitGM.z/gy)*gy : clean(hitGM.z)) : (zUp ? 256 : -256);
      return {x,y,z,hitGM,normalGM:normalGM.clone(),hitSurface:false};
    }
    const origin=alignOriginToSurface(hitGM,normalGM,ghostBounds,p.grid,doSnap);
    return {...origin,hitGM,normalGM:normalGM.clone(),hitSurface:false};
  }
  function updateGhostAt(clientX, clientY, p=props.current) {
    if (!p.placement || preview || blocked || !ghostSpec) { hideGhost(); return null; }
    const target=raycastPlacement(clientX,clientY,p);
    if (!target) { hideGhost(); request(); return null; }
    ghostGroup.position.set(target.x,target.y,target.z);
    ghostGroup.visible=true;
    ghostAnchor.position.set(
      target.hitGM.x+target.normalGM.x*0.15,
      target.hitGM.y+target.normalGM.y*0.15,
      target.hitGM.z+target.normalGM.z*0.15
    );
    _anchorQ.setFromUnitVectors(_anchorZ,target.normalGM);
    ghostAnchor.quaternion.copy(_anchorQ);
    const dist=camera.position.distanceTo(convert(new THREE.Vector3(target.hitGM.x,target.hitGM.y,target.hitGM.z)));
    const ringScale=THREE.MathUtils.clamp(dist*0.018,4,28);
    ghostAnchor.scale.setScalar(ringScale);
    ghostAnchor.visible=true;
    if (hud && !modal && !snap.source) {
      const fmt=n=>Number(n.toFixed(1));
      hud.hidden=false;
      hud.dataset.mode="place";
      hud.textContent=`배치 미리보기 (${target.hitSurface?"표면":"바닥"}) · X ${fmt(target.x)}  Y ${fmt(target.y)}  Z ${fmt(target.z)} · Ctrl 자유 위치 · 클릭 배치 · Esc 해제`;
    }
    request();
    return target;
  }
  function refreshGhostFromLastMouse(p=props.current) {
    if (!hasMouse || !p.placement || preview || blocked) return;
    const rect=canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    updateGhostAt(rect.left+lastMouse.x,rect.top+lastMouse.y,p);
  }
  function removeEntry(entry) {
    if (entry===selected) transform.detach();
    const helper=highlights.get(entry.instance.name);
    if (helper) {
      release(helper);
      highlights.delete(entry.instance.name);
    }
    release(entry.cone);
    disposeOwned(entry);
    overlays.remove(entry);
    if (entry.visual!==entry.root) entry.visual.removeFromParent();
    entry.root.removeFromParent();
    entries.delete(entry.instance.name);
  }
  function syncInstances(p,mode) {
    assets.retain(p.models);
    const live=new Set(), cameras=[];
    for (const layer of p.draft.layers) {
      if (layer.resourceType!=="GMRInstanceLayer" || layer.visible===false) continue;
      const spatial=p.draft.layer3dNames.includes(layer.name);
      for (const instance of layer.instances??[]) {
        if (p.show2d && isFlatInstance(instance,objectMap,p.objectMappings)) continue;
        const instSpatial = isSpatial(instance,objectMap);
        const mapped = !instSpatial ? p.objectMappings?.[instance.objectId?.name] : null;
        if (!spatial && !instSpatial && !mapped?.model) continue;
        live.add(instance.name);
        let entry=entries.get(instance.name);
        const cam=isCamera(instance);
        if (entry && entry.cam!==cam) {removeEntry(entry);entry=null;}
        if (!entry) {
          const root=new THREE.Group();
          root.name=instance.name;
          world.add(root);
          // TransformControls needs a decomposable TRS handle. GM matrix_build scales
          // the rotated axes in world space, so keep a separate render matrix for props.
          const visual=cam?root:new THREE.Group();
          if (!cam) {
            visual.name=instance.name;
            visual.matrixAutoUpdate=false;
            world.add(visual);
          }
          entry={root,visual,cam};
          entries.set(root.name,entry);
          if (cam) {
            const body=assets.cameraBody.clone();
            if (zUp) body.rotation.x=-Math.PI/2;
            root.add(body);
          }
        }
        const {root}=entry;
        const extra=!cam && !instSpatial ? p.draft.instanceTransforms?.[instance.name] : null;
        const baseValues=instance===entry.instance && entry.objectMapRef===objectMap && entry.baseValues
          ? entry.baseValues : valuesOf(instance,zUp,objectMap);
        const values=extra ? {...baseValues,z:extra.z??0,rotX:extra.rotX??0,rotY:extra.rotY??0,scaleZ:extra.scaleZ??1} : baseValues;
        if (snap.source===entry && ((snap.dragging && entry.instance!==instance) || layer.hierarchyFrozen || instance.frozen)) snap.cancel();
        entry.instance=instance;entry.layer=layer;entry.baseValues=baseValues;entry.values=values;entry.objectMapRef=objectMap;
        const inModal=modal?.entries?.includes(entry);
        if (drag?.entry!==entry && !inModal && !(snap.dragging && snap.source===entry)) {
          root.position.set(instance.x,instance.y,values.z);
          if (cam) {
            const tilt=-rad(THREE.MathUtils.clamp(values.pitch,-89.99,89.99));
            if (zUp) root.rotation.set(tilt,0,rad(values.yaw),"ZXY");
            else root.rotation.set(tilt,-rad(values.yaw),0,"YXZ");
          }
          else {
            // GML matrix_build applies local Y, X, Z in sequence.
            root.rotation.set(-rad(values.rotX),-rad(values.rotY),-rad(instance.rotation??0),"ZXY");
            root.scale.set(instance.scaleX??1,instance.scaleY??1,values.scaleZ);
          }
        }
        if (cam) {
          cameras.push(entry);
          const stamp=[values.fov,values.znear,values.zfar,aspect].join(":");
          if (stamp!==entry.stamp) {
            release(entry.cone);
            entry.stamp=stamp;
            entry.cone=frustum(values,aspect);
            if (zUp) entry.cone.rotation.x=-Math.PI/2;
            root.add(entry.cone);
          }
        } else {
          const modelName = values.model || mapped?.model || "";
          const model = p.models.get(modelName);
          const spriteName = !model ? (objectSprites.get(instance.objectId?.name) || "") : "";
          const mappedSpriteName = mapped?.model ? (objectSprites.get(instance.objectId?.name) || "") : spriteName;
          const sprInfo = mappedSpriteName ? spriteMeta.get(mappedSpriteName) : null;
          let boxInfo = null;
          if (!cam && instance.objectId?.name !== PROP && sprInfo && sprInfo.width > 0 && sprInfo.height > 0) {
            const w = Number(sprInfo.width);
            const h = Number(sprInfo.height);
            const ox = Number(sprInfo.origin?.x ?? w / 2);
            const oy = Number(sprInfo.origin?.y ?? h / 2);
            boxInfo = zUp
              ? { w, h, d: 32, cx: w / 2 - ox, cy: h / 2 - oy, cz: 0 }
              : { w, h: 32, d: h, cx: w / 2 - ox, cy: 0, cz: h / 2 - oy };
          }
          const boxKey = boxInfo ? `${boxInfo.w}x${boxInfo.h}x${boxInfo.d}@${boxInfo.cx},${boxInfo.cy},${boxInfo.cz}` : "";
          const spriteVer = spriteName ? (versions.get(spriteName) ?? 0) : "";
          const wire = p.wireframe ? 1 : 0;
          const tileRepeat = mapped?.tileRepeat === true;
          const tileSize = Math.max(1, Number(mapped?.tileSize) || 16);
          const totSx = Math.abs((instance.scaleX ?? 1) * (Number(mapped?.scaleX) || 1));
          const totSy = Math.abs((instance.scaleY ?? 1) * (Number(mapped?.scaleY) || 1));
          const totSz = Math.abs((values.scaleZ ?? 1) * (Number(mapped?.scaleZ) || 1));
          const mapKey = mapped ? [
            mapped.model, mapped.offsetX??0, mapped.offsetY??0, mapped.offsetZ??0,
            mapped.rotX??0, mapped.rotY??0, mapped.rotZ??0,
            mapped.scaleX??1, mapped.scaleY??1, mapped.scaleZ??1,
            mapped.showBounds!==false?1:0,
            tileRepeat ? `t:${tileSize}:${clean(totSx)}:${clean(totSy)}:${clean(totSz)}` : "t:0"
          ].join(",") : "";
          const stamp = modelName + ":" + (model?.version??model?.build?.mtimeMs??"missing") + (mapKey ? "|m:" + mapKey : "") + "|s:" + spriteName + ":" + spriteVer + "|b:" + boxKey + "|w:" + wire;
          if (stamp!==entry.stamp) {
            if (snap.source===entry) snap.cancel();
            entry.stamp=stamp;
            entry.visual.userData.resource=null;
            disposeOwned(entry);
            overlays.remove(entry);
            if (mapped?.model && model) {
              entry.visual.clear();
              const holder = new THREE.Group();
              holder.position.set(Number(mapped.offsetX)||0, Number(mapped.offsetY)||0, Number(mapped.offsetZ)||0);
              holder.rotation.set(-rad(Number(mapped.rotX)||0), -rad(Number(mapped.rotY)||0), -rad(Number(mapped.rotZ)||0), "ZXY");
              holder.scale.set(Number(mapped.scaleX)||1, Number(mapped.scaleY)||1, Number(mapped.scaleZ)||1);
              entry.visual.add(holder);
              if (mapped.showBounds !== false) {
                const wireBox = mappedBoxWire.clone();
                wireBox.userData.noPlacementHit = true;
                if (boxInfo) {
                  wireBox.scale.set(boxInfo.w/32, boxInfo.h/32, boxInfo.d/32);
                  wireBox.position.set(boxInfo.cx, boxInfo.cy, boxInfo.cz);
                }
                entry.visual.add(wireBox);
              }
              assets.attach(holder, model, versions, () => {
                if (tileRepeat) {
                  disposeOwned(entry);
                  entry.tileOwned = applyBoxTileUv(holder, totSx, totSy, totSz, tileSize);
                }
                entry.visual.userData.loaded = holder.userData.loaded;
                entry.visual.userData.uniqueLocalVertices = holder.userData.uniqueLocalVertices;
                overlays.sync(entry, props.current.colliders);
              }, !!p.wireframe);
            } else {
              assets.attach(entry.visual, model, versions, () => overlays.sync(entry, props.current.colliders), !!p.wireframe, spriteName, boxInfo);
            }
          }
          entry.bounds=model?.bounds;
          entry.boxBounds=boxInfo
            ? [boxInfo.cx-boxInfo.w*0.5, boxInfo.cy-boxInfo.h*0.5, boxInfo.cz-boxInfo.d*0.5,
               boxInfo.cx+boxInfo.w*0.5, boxInfo.cy+boxInfo.h*0.5, boxInfo.cz+boxInfo.d*0.5]
            : null;
          overlays.sync(entry,p.colliders);
        }
      }
    }
    for (const [name,entry] of entries) if (!live.has(name)) removeEntry(entry);
    const idList=Array.isArray(p.selectedIds) && p.selectedIds.length
      ? p.selectedIds
      : (p.selected ? [p.selected] : []);
    selectedEntries=[];
    const seen=new Set();
    for (const id of idList) {
      if (seen.has(id)) continue;
      const e=entries.get(id);
      if (e) { seen.add(id); selectedEntries.push(e); }
    }
    selected=entries.get(p.selected) ?? selectedEntries[0];
    if (snap.source && (snap.source!==selected || p.placement)) snap.cancel();
    if (modal && (p.placement || modal.entries.some(e=>!entries.has(e.instance.name)))) finishModal(false);
    gameEntry=selected?.cam ? selected : cameras.find(c=>c.values.autoApply || c.values.useSurface)??cameras[0];
    preview=!!(p.preview && gameEntry);
    for (const entry of cameras) entry.root.visible=!preview;
    axes.visible=!preview;
    grid.visible=!preview && p.grid.visible;
    syncHighlights(p);
    syncGhostSpec(p);
    const enabled=!!selected && !preview && !p.placement && !blocked && !selected.layer.hierarchyFrozen && !selected.instance.frozen;
    if (!drag) {
      if (enabled) {
        transform.setMode(selected.cam && mode==="scale" ? "translate" : mode);
        const spatial=isSpatial(selected.instance,objectMap);
        const can3d=spatial || p.draft.layer3dNames.includes(selected.layer?.name) || !!p.draft.instanceTransforms?.[selected.instance.name] || !!p.objectMappings?.[selected.instance.objectId?.name]?.model;
        transform.showX=can3d || mode!=="rotate";
        transform.showY=transform.showX && !(zUp && selected.cam && mode==="rotate");
        transform.showZ=(can3d || mode==="rotate") && !(!zUp && selected.cam && mode==="rotate");
        transform.attach(selected.root);
      } else transform.detach();
    }
    syncControls();
  }
  function syncControls() {
    orbit.enabled=!blocked && !preview && !drag && !modal && !snap.source;
    // Transform handles are intentionally hidden; all transforms use G/R/S shortcuts or inspector inputs.
    transform.enabled=false;
    transform.getHelper().visible=false;
    canvas.style.cursor=(snap.source || modal || props.current.placement) && !preview?"crosshair":"default";
  }
  function updateModalHud(res) {
    if (!hud) return;
    hud.hidden=false;
    hud.textContent=`${res.hud} · X/Y/Z 축 · 클릭/Enter 확정 · 우클릭/Esc 취소`;
  }
  function refreshModal(shiftKey, altKey) {
    if (!modal) return;
    modal.shiftKey=!!shiftKey;
    modal.altKey=!!altKey;
    const res=modal.op.update(modal.mouse,modal.shiftKey,modal.altKey);
    for (const item of modal.entries) overlays.transform(item);
    guides.show(res.guides,res.pivot,res.guideQuat,Math.max(1000,(camera.far||10000)*0.25));
    updateModalHud(res);
    request();
  }
  function startModal(keyMode) {
    if (modal || drag || blocked || preview) return;
    const candidates=selectedEntries.filter(e=>!e.layer?.hierarchyFrozen && !e.instance?.frozen && !(keyMode==="s" && e.cam));
    if (!candidates.length) return;
    // Keep primary entry first so its local orientation drives Local mode.
    if (selected && candidates.includes(selected)) {
      candidates.splice(candidates.indexOf(selected),1);
      candidates.unshift(selected);
    }
    cancelCtrlShift();
    cancelMarquee();
    fly.clear();
    resetFlyMotion();
    const rect=canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (!hasMouse) {
      const pWorld=new THREE.Vector3();
      candidates[0].root.getWorldPosition(pWorld);
      const ndc=pWorld.project(camera);
      lastMouse.x=(ndc.x+1)*rect.width*0.5;
      lastMouse.y=(1-ndc.y)*rect.height*0.5;
    }
    const primaryEntry=candidates[0];
    const spatial=isSpatial(primaryEntry.instance,objectMap);
    const p=props.current;
    const can3d=spatial || p.draft.layer3dNames.includes(primaryEntry.layer?.name) || !!p.draft.instanceTransforms?.[primaryEntry.instance.name] || !!p.objectMappings?.[primaryEntry.instance.objectId?.name]?.model;
    press=null;
    const space=p.space==="local"?"local":"world";
    const op=createModalTransform({entries:candidates,entry:primaryEntry,mode:keyMode,space,camera,world,rect,startMouse:lastMouse,zUp,can3d});
    modal={
      entry:primaryEntry,
      entries:op.entries,
      mode:keyMode,
      op,
      mouse:{x:lastMouse.x,y:lastMouse.y},
      cursor:{x:lastMouse.x,y:lastMouse.y},
      locked:false,
      shiftKey:false,
      altKey:false
    };
    refreshModal(false,false);
    syncControls();
    try {
      const req=canvas.requestPointerLock?.();
      if (req?.catch) req.catch(()=>{});
    } catch {}
    request();
  }
  function drawModalCursor() {
    if (!marker) return;
    if (!modal || !modal.locked) {
      if (!snap.source) marker.hidden=true;
      return;
    }
    marker.hidden=false;
    marker.style.width="10px";
    marker.style.height="10px";
    marker.style.background="#ffdf85";
    marker.style.transform=`translate(${modal.cursor.x}px,${modal.cursor.y}px) translate(-50%,-50%)`;
  }
  function finishModal(commit=false) {
    if (!modal) return;
    const {entries:modalEntries,op}=modal;
    modal=null;
    if (document.pointerLockElement===canvas) {
      try { document.exitPointerLock?.(); } catch {}
    }
    if (marker && !snap.source) marker.hidden=true;
    const patches=commit ? op.buildPatches() : null;
    if (!commit) op.restore();
    for (const item of modalEntries) overlays.transform(item);
    guides.hide();
    if (hud) {hud.hidden=true;hud.textContent="";}
    syncControls();
    if (commit && patches && Object.keys(patches).length) {
      if (props.current.onEditBatch) props.current.onEditBatch(patches);
      else for (const [name,patch] of Object.entries(patches)) props.current.onEdit(name,patch);
    }
    request();
  }
  function pointerLockChange() {
    const lockedNow=document.pointerLockElement===canvas;
    if (!modal) {
      if (lockedNow) {
        try { document.exitPointerLock?.(); } catch {}
      }
      return;
    }
    if (modal.locked && !lockedNow) {
      finishModal(false);
      return;
    }
    modal.locked=lockedNow;
    drawModalCursor();
    request();
  }

  function update(p) {
    active=p.active;
    blocked=p.blocked || !active;
    if (!p.easyMove) {
      cancelCtrlShift();
      fly.clear();
      resetFlyMotion();
    }
    if (blocked || p.preview) stopInput();
    if (!active) {
      orbit.enabled=transform.enabled=false;
      cancelAnimationFrame(frame);
      frame=0;
      return;
    }
    width=Math.max(1,Number(p.draft.roomSettings?.Width)||1);
    height=Math.max(1,Number(p.draft.roomSettings?.Height)||1);
    const nextHorizontal=p.draft.floorPlane!=="XY";
    if (horizontal!==nextHorizontal) {
      horizontal=nextHorizontal;
      surface.rotation.x=horizontal?-Math.PI/2:0;
      ground.normal.set(0,horizontal?1:0,horizontal?0:1);
      if (originSet && !preview) fit();
    }
    const view=p.gameView;
    aspect=view?.visible && view.wview>0 && view.hview>0 ? view.wview/view.hview : width/height;
    if (previousSprites!==p.sprites) {
      versions=new Map(p.sprites.map(s=>[s.name,s.mtime]));
      spriteMeta=new Map(p.sprites.map(s=>[s.name,s]));
      previousSprites=p.sprites;
    }
    if (previousObjects!==p.objects) {
      objectSprites=new Map((p.objects??[]).map(o=>[o.name,o.spriteName||""]));
      objectMap=new Map((p.objects??[]).map(o=>[o.name,o]));
      previousObjects=p.objects;
    }
    if (extent!==width+"x"+height) {
      extent=width+"x"+height;
      floor?.dispose();
      floor=makeFloor(width,height);
      surface.add(floor.plane);
      lastGrid=null;
    }
    floor.update(p,p.reference && !p.show2d);
    if (lastGrid!==p.grid) {
      release(grid);
      grid=roomGrid(width,height,p.grid);
      surface.add(grid);lastGrid=p.grid;
    }
    if (!originSet) {
      if (p.initialCamera) {
        const {pos,target,basis}=p.initialCamera;
        convert(orbit.target.fromArray(target));
        if (basis==="gm") convert(camera.position.fromArray(pos));
        else {
          // Maintain the relative viewing angle of a legacy Z-up editor camera.
          const [x,y,z]=pos.map((v,i)=>v-target[i]);
          camera.position.set(x,z,-y).add(orbit.target);
        }
        orbit.update();
      } else fit();
      originSet=true;
    }
    syncInstances(p,p.mode);
    request();
  }

  function beginDrag(event) {
    if (event.value && selected) {
      const {root}=selected;
      orbit.enabled=false;
      press=null;
      drag={entry:selected,position:root.position.clone(),rotation:root.rotation.clone(),scale:root.scale.clone(),
        axis:transform.axis,mode:transform.mode};
    } else if (drag) {
      const {entry,position,rotation,scale,mode}=drag;
      const {root}=entry;
      drag=null;
      orbit.enabled=!blocked && !preview;
      const patch={};
      const delta=(key,from,to)=>{
        if (Math.abs(from-to)>1e-7) patch[key]=clean(to);
      };
      if (mode==="translate") {
        for (const key of ["x","y","z"]) delta(key,position[key],root.position[key]);
      } else if (mode==="scale") {
        for (const key of ["X","Y","Z"]) delta("scale"+key,scale[key.toLowerCase()],root.scale[key.toLowerCase()]);
      } else if (entry.cam) {
        if (zUp) delta("yaw",deg(rotation.z),deg(root.rotation.z));
        else delta("yaw",-deg(rotation.y),-deg(root.rotation.y));
        delta("pitch",-deg(rotation.x),-deg(root.rotation.x));
      } else {
        delta("rotX",-deg(rotation.x),-deg(root.rotation.x));
        delta("rotY",-deg(rotation.y),-deg(root.rotation.y));
        delta("rotation",-deg(rotation.z),-deg(root.rotation.z));
      }
      if (Object.keys(patch).length) props.current.onEdit(root.name,patch);
      request();
    }
  }
  function objectChange() {
    if (!drag) return;
    const p=props.current;
    const {root}=drag.entry;
    if (p.snap && drag.mode==="translate" && !free) {
      for (const key of ["x","y","z"]) {
        if (!drag.axis?.includes(key.toUpperCase())) continue;
        const interval=key==="y" || (horizontal && key==="z") ? p.grid.gridY:p.grid.gridX;
        root.position[key]=Math.round(root.position[key]/interval)*interval;
      }
    }
    if (drag.entry.cam && drag.mode==="rotate") {
      root.rotation[zUp?"y":"z"]=0;
      root.rotation.x=THREE.MathUtils.clamp(root.rotation.x,-rad(89.99),rad(89.99));
    }
    overlays.transform(drag.entry);
    request();
  }
  function stopInput() {
    rightDown=false;ctrlDown=false;cancelCtrlShift();cancelMarquee();fly.clear();resetFlyMotion();press=null;
    if (snap.source) {
      snap.cancel();
      syncControls();
    }
    if (modal) finishModal(false);
    if (drag) {
      const {entry,position,rotation,scale}=drag;
      drag=null;
      entry.root.position.copy(position);
      entry.root.rotation.copy(rotation);
      entry.root.scale.copy(scale);
      overlays.transform(entry);
      transform.dragging=false;
      transform.axis=null;
      orbit.enabled=!blocked && !preview;
      request();
    }
  }
  let free=false;
  function modifiers(event) {
    ctrlDown=!!event.ctrlKey;
    free=event.ctrlKey || event.altKey;
    const gridSnap=props.current.snap && !free;
    transform.setRotationSnap(gridSnap ? Math.PI/12 : null);
    transform.setScaleSnap(gridSnap ? 0.1 : null);
  }
  function down(event) {
    if (blocked || preview) return;
    axisAnim.cancel();
    const rect=canvas.getBoundingClientRect();
    if (!modal?.locked) {
      lastMouse.x=event.clientX-rect.left;
      lastMouse.y=event.clientY-rect.top;
      hasMouse=true;
    }
    if (modal) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.button===2) finishModal(false);
      else if (event.button===0) finishModal(true);
      return;
    }
    if (snap.source) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.button===2) stopInput();
      else if (event.button===0 && !snap.dragging) snap.begin(event);
      return;
    }
    modifiers(event);
    if (event.button===2) {
      if (marquee) { cancelMarquee(); press=null; return; }
      rightDown=true;
    }
    if (event.button===0) press={x:event.clientX,y:event.clientY,lx:lastMouse.x,ly:lastMouse.y,shiftKey:event.shiftKey,pointerId:event.pointerId};
  }
  function move(event) {
    const rect=canvas.getBoundingClientRect();
    if (modal) {
      if (document.pointerLockElement===canvas) {
        modal.locked=true;
        const dx=event.movementX||0, dy=event.movementY||0;
        modal.mouse.x+=dx;
        modal.mouse.y+=dy;
        const w=Math.max(1,rect.width), h=Math.max(1,rect.height);
        modal.cursor.x=(((modal.cursor.x+dx)%w)+w)%w;
        modal.cursor.y=(((modal.cursor.y+dy)%h)+h)%h;
        drawModalCursor();
      } else {
        modal.locked=false;
        const nx=event.clientX-rect.left, ny=event.clientY-rect.top;
        lastMouse.x=nx; lastMouse.y=ny; hasMouse=true;
        modal.mouse.x=nx; modal.mouse.y=ny;
        modal.cursor.x=nx; modal.cursor.y=ny;
        drawModalCursor();
      }
      refreshModal(event.shiftKey,event.altKey);
      return;
    }
    const nx=event.clientX-rect.left, ny=event.clientY-rect.top;
    lastMouse.x=nx;
    lastMouse.y=ny;
    hasMouse=true;
    if (snap.dragging && (event.buttons&2)) {stopInput();return;}
    snap.track(event);
    if (snap.source) return;
    modifiers(event);
    if (props.current.placement && !preview && !blocked) {
      updateGhostAt(event.clientX,event.clientY,props.current);
      return;
    }
    if (marquee && marquee.pointerId===event.pointerId) {
      marquee.endX=nx;
      marquee.endY=ny;
      drawMarquee();
      return;
    }
    if (press && !props.current.placement && !drag && (event.buttons&1) && Math.hypot(event.clientX-press.x,event.clientY-press.y)>4) {
      marquee={
        startX:press.lx,
        startY:press.ly,
        endX:nx,
        endY:ny,
        shiftKey:press.shiftKey,
        pointerId:press.pointerId
      };
      press=null;
      try { canvas.setPointerCapture?.(marquee.pointerId); } catch {}
      drawMarquee();
      return;
    }
    if (press && Math.hypot(event.clientX-press.x,event.clientY-press.y)>4) press=null;
  }
  function up(event) {
    if (event.button===2) {rightDown=false;fly.delete("KeyQ");fly.delete("KeyE");}
    if (snap.source) {
      if (event.button===0) {
        const name=snap.source.root.name;
        const patch=snap.finish(event);
        syncControls();
        if (patch) props.current.onEdit(name,patch);
      }
      return;
    }
    if (marquee && event.button===0 && marquee.pointerId===event.pointerId) {
      const boxState=marquee;
      cancelMarquee();
      if (preview || blocked || props.current.placement) return;
      const rect=canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      camera.updateMatrixWorld();
      camera.updateProjectionMatrix();
      const selRect={
        minX:Math.min(boxState.startX,boxState.endX),
        maxX:Math.max(boxState.startX,boxState.endX),
        minY:Math.min(boxState.startY,boxState.endY),
        maxY:Math.max(boxState.startY,boxState.endY)
      };
      const isCrossing=boxState.endX<boxState.startX;
      const matched=[];
      const itemBox=new THREE.Box3();
      for (const entry of entries.values()) {
        if (!entry.root.visible || entry.layer?.visible===false || entry.layer?.hierarchyFrozen || entry.instance?.frozen) continue;
        entry.root.updateWorldMatrix(true,true);
        itemBox.setFromObject(entry.visual);
        if (boxMatchesMarquee(itemBox,camera,selRect,rect.width,rect.height,isCrossing)) {
          matched.push(entry.instance.name);
        }
      }
      props.current.onBoxSelect?.(matched,boxState.shiftKey);
      return;
    }
    if (!press || event.button!==0 || drag || preview || blocked) return;
    const shiftKey=press.shiftKey || event.shiftKey;
    press=null;
    const rect=canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    ray.setFromCamera({x:(event.clientX-rect.left)/rect.width*2-1,y:1-(event.clientY-rect.top)/rect.height*2},camera);
    const p=props.current;
    if (p.placement) {
      const target=raycastPlacement(event.clientX,event.clientY,p);
      if (target) p.onPlace({x:target.x,y:target.y,z:target.z},free,horizontal,true);
      return;
    }
    const roots=Array.from(entries.values(),e=>e.visual);
    let hit=ray.intersectObjects(roots,true)[0]?.object;
    while (hit && hit.parent!==world) hit=hit.parent;
    const entry=entries.get(hit?.name);
    p.onSelect(entry?.instance,entry?.layer,shiftKey);
  }
  const shell = host.closest(".resource-shell [role=region]");
  const keyTarget = shell ?? window;
  function keyDown(event) {
    if (!active || hasEditingFocus(event,shell)) return;
    if (blocked || preview || event.target.isContentEditable ||
      event.target.closest?.("input,select,textarea,[contenteditable]:not([contenteditable=false]),[role=dialog]") || document.querySelector("dialog[open]")) return;
    ctrlDown=!!event.ctrlKey;
    const key=event.key.toLowerCase();
    if (modal) {
      if (key==="escape") {finishModal(false);event.preventDefault();event.stopImmediatePropagation();return;}
      if (key==="enter") {finishModal(true);event.preventDefault();event.stopImmediatePropagation();return;}
      if (key==="alt" || key==="shift") {
        refreshModal(event.shiftKey,event.altKey);
        if (key==="alt") event.preventDefault();
        return;
      }
      if (modal.op.key(key,event.shiftKey)) {
        refreshModal(event.shiftKey,event.altKey);
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    if (marquee && key==="escape") {
      cancelMarquee();
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (snap.source) {
      if (key==="escape") {stopInput();event.preventDefault();event.stopImmediatePropagation();return;}
      if (snap.key(key)) {event.preventDefault();event.stopImmediatePropagation();return;}
      if (snap.dragging || (!event.ctrlKey && !event.metaKey && ["v","escape","g","r","s","f"].includes(key))) {
        event.preventDefault();event.stopImmediatePropagation();
      }
      return;
    }
    if (drag) {
      if (key==="escape") stopInput();
      if (["escape","delete","backspace"].includes(key)) {event.preventDefault();event.stopImmediatePropagation();}
      return;
    }
    if (event.metaKey || event.altKey) return;
    const easyMove=!!props.current.easyMove;
    const flyToken=easyMove ? flyTokenOf(event) : "";
    const flyName=flyToken ? FLY_CODE_MAP[flyToken] : "";
    if (event.ctrlKey) {
      free=true;
      if (props.current.placement && !event.repeat) refreshGhostFromLastMouse(props.current);
      if (!easyMove) return;
      if (flyName==="shift") {
        if (fly.size>0 || rightDown) {
          cancelCtrlShift();
          fly.add(flyToken);
          if (!flyTime) flyTime=performance.now();
          request();
        } else if (!event.repeat) {
          cancelCtrlShift();
          ctrlShiftTimer=window.setTimeout(()=>{
            ctrlShiftTimer=0;
            if (!dead && active && !blocked && !preview && !modal && !snap.source && !drag && ctrlDown) {
              fly.add(flyToken);
              if (!flyTime) flyTime=performance.now();
              request();
            }
          },160);
        }
        return;
      }
      if (flyName==="s" || flyName==="d") {
        if (fly.size===0 && !rightDown) return;
        cancelCtrlShift();
        fly.add(flyToken);
        if (!flyTime) flyTime=performance.now();
        request();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (flyName==="w" || flyName==="a" || flyName==="space" || (rightDown && (flyName==="q" || flyName==="e"))) {
        cancelCtrlShift();
        fly.add(flyToken);
        if (!flyTime) flyTime=performance.now();
        request();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.key==="Control") {
        if (fly.size>0 || flyVelocity.lengthSq()>0) request();
        return;
      }
      // Preserve Ctrl+Shift+Z / ArrowUp / etc. without shifting the camera down.
      cancelCtrlShift();
      fly.delete("ShiftLeft");
      fly.delete("ShiftRight");
      if (fly.size===0) resetFlyMotion();
      return;
    }
    if (flyName==="s") {
      if (!rightDown && canScaleSelected()) {
        if (!event.repeat) {
          setMode("scale");
          startModal("s");
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      cancelCtrlShift();
      const idle=fly.size===0 && flyVelocity.lengthSq()===0;
      fly.add(flyToken);
      if (idle) flyTime=performance.now();
      request();
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (["w","a","d","space","shift"].includes(flyName) || (rightDown && (flyName==="q" || flyName==="e"))) {
      if (flyName!=="shift") cancelCtrlShift();
      const idle=fly.size===0 && flyVelocity.lengthSq()===0;
      fly.add(flyToken);
      if (idle) flyTime=performance.now();
      request();
      if (flyName!=="shift") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    if (rightDown || event.repeat) return;
    if (key==="v" && selected && !selected.layer?.hierarchyFrozen && !selected.instance?.frozen && !blocked && !preview && selected?.visual.userData.uniqueLocalVertices?.length) {
      press=null;
      transform.axis=null;
      if (hasMouse) {
        const rect=canvas.getBoundingClientRect();
        snap.seedCursor(rect.left+lastMouse.x,rect.top+lastMouse.y);
      }
      snap.start(selected);
      syncControls();
    } else if (key==="f") {
      cancelCtrlShift();
      fly.delete("ShiftLeft");
      fly.delete("ShiftRight");
      focus(event.shiftKey);
    } else if (["g","r","s"].includes(key)) {
      if (key==="s" && !canScaleSelected()) return;
      if (!selectedEntries.some(e=>!e.layer?.hierarchyFrozen && !e.instance?.frozen)) return;
      setMode({g:"translate",r:"rotate",s:"scale"}[key]);
      startModal(key);
    } else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function keyUp(event) {
    ctrlDown=!!event.ctrlKey;
    const key=event.key.toLowerCase();
    if (modal && (key==="alt" || key==="shift")) {
      refreshModal(event.shiftKey,event.altKey);
    }
    if (event.key==="Control") {
      cancelCtrlShift();
      free=!!event.ctrlKey || !!event.altKey;
      if (props.current.placement) refreshGhostFromLastMouse(props.current);
    }
    if (Object.hasOwn(FLY_CODE_MAP,event.code)) {
      if (FLY_CODE_MAP[event.code]==="shift") cancelCtrlShift();
      fly.delete(event.code);
    } else if (key==="shift") {
      cancelCtrlShift();
      fly.delete("ShiftLeft");
      fly.delete("ShiftRight");
    } else if (key===" ") {
      fly.delete("Space");
    } else if (["w","a","s","d","q","e"].includes(key)) {
      fly.delete("Key"+key.toUpperCase());
    }
    if (key==="v" && snap.source) {snap.release();syncControls();}
    if (flyVelocity.lengthSq()>0 || fly.size>0) request();
  }
  // A second mouse button during a captured drag doesn't generate a new pointerdown.
  function mouseDown(event) {
    if (event.button===2 && snap.dragging) {event.preventDefault();stopInput();}
  }
  function lostCapture() {if (snap.dragging) stopInput();}
  function changed() {
    if (axisAnim.active && !aligning) axisAnim.cancel();
    if (isOrtho && !aligning) {
      const curDir=ortho.position.clone().sub(orbit.target).normalize();
      if (curDir.lengthSq()>1e-6 && curDir.dot(orthoDir)<0.9999) {
        aligning=true;
        switchToPerspective(curDir);
        orbit.update();
        aligning=false;
      }
    }
    if (originSet) saveCamera();
    if (props.current.placement && hasMouse) refreshGhostFromLastMouse(props.current);
    request();
  }
  function focus(all=false) {
    if (preview) return;
    if (all) { fit(null); return; }
    if (selectedEntries.length>1) fit(selectedEntries.map(e=>e.visual));
    else fit(selected?.visual);
  }
  function wheel(event) {axisAnim.cancel();if (active) event.preventDefault();}
  transform.addEventListener("dragging-changed",beginDrag);
  transform.addEventListener("objectChange",objectChange);
  transform.addEventListener("change",request);
  orbit.addEventListener("change",changed);
  canvas.addEventListener("pointerdown",down,true);
  canvas.addEventListener("mousedown",mouseDown,true);
  canvas.addEventListener("lostpointercapture",lostCapture);
  function pointerLeave() {
    if (props.current.placement) hideGhost();
  }
  canvas.addEventListener("pointermove",move,true);
  canvas.addEventListener("pointerleave",pointerLeave);
  canvas.addEventListener("pointerup",up);
  canvas.addEventListener("pointercancel",stopInput);
  canvas.addEventListener("wheel",wheel,{passive:false});
  keyTarget.addEventListener("keydown",keyDown,true);
  keyTarget.addEventListener("keyup",keyUp);
  window.addEventListener("blur",stopInput);
  document.addEventListener("pointerlockchange",pointerLockChange);
  return {update,focus,alignAxis,toggleOrtho,dispose(){
    dead=true;
    stopInput();
    cancelAnimationFrame(frame);
    observer.disconnect();
    keyTarget.removeEventListener("keydown",keyDown,true);
    keyTarget.removeEventListener("keyup",keyUp);
    window.removeEventListener("blur",stopInput);
    document.removeEventListener("pointerlockchange",pointerLockChange);
    canvas.removeEventListener("pointerdown",down,true);
    canvas.removeEventListener("mousedown",mouseDown,true);
    canvas.removeEventListener("lostpointercapture",lostCapture);
    canvas.removeEventListener("pointermove",move,true);
    canvas.removeEventListener("pointerleave",pointerLeave);
    canvas.removeEventListener("pointerup",up);
    canvas.removeEventListener("pointercancel",stopInput);
    canvas.removeEventListener("wheel",wheel);
    orbit.removeEventListener("change",changed);
    unbindNavigation();
    orbit.dispose();
    transform.removeEventListener("dragging-changed",beginDrag);
    transform.removeEventListener("objectChange",objectChange);
    transform.removeEventListener("change",request);
    for (const entry of entries.values()) removeEntry(entry);
    transform.dispose();
    for (const helper of highlights.values()) release(helper);
    highlights.clear();
    release(axes);release(grid);
    floor?.dispose();
    assetPlanes.dispose();
    assets.dispose();
    overlays.dispose();
    snap.dispose();
    guides.dispose();
    mappedBoxWire.geometry.dispose();
    mappedBoxWire.material.dispose();
    disposeGhostOwned();
    ghostGroup.removeFromParent();
    ghostAnchor.removeFromParent();
    ghostWireGeo.dispose();
    ghostWireMat.dispose();
    ghostAnchorGeo.dispose();
    ghostAnchorMat.dispose();
    context.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }};
}
