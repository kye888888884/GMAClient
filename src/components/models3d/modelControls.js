import { hasEditingFocus } from "../../utils/editorKeys";
import * as THREE from "three";
import { displayPoint } from "./gmSpace.js";
import { partMatrix } from "./editableMesh.js";
import {
  addVertex,
  connectVertexPath,
  deleteElements,
  dissolveEdges,
  dissolveFaces,
  dissolveVertices,
  extrudeToPoint,
  limitedDissolve,
  makeEdgeFace,
  mergeVertices,
  subdivideEdges
} from "./meshOps.ts";
import { createCage, beginPreview, pick, pickMarquee } from "./meshOverlay.js";
import { axes, createTransform, transformedParts, transformTarget, vertexIds } from "./transform.js";
import { extrusionNormal, topologyPreview } from "./topologyPreview.js";
import { createPartVertexSnap } from "./partVertexSnap.js";

function guides(scene) {
  const lines={};
  for (const [key,color] of Object.entries({x:0xff5353,y:0x4cd984,z:0x5297ff})) {
    const geometry=new THREE.BufferGeometry().setFromPoints([axes[key].clone().negate(),axes[key]]);
    const line=new THREE.Line(geometry,new THREE.LineBasicMaterial({color,depthTest:false,depthWrite:false}));
    line.visible=false;
    line.renderOrder=11;
    lines[key]=line;
    scene.add(line);
  }
  return {
    show(keys,pivot,length,quat=null) {
      for (const [key,line] of Object.entries(lines)) {
        line.visible=keys.includes(key);
        if (line.visible) {
          line.position.copy(pivot);
          if (quat) line.quaternion.copy(quat);
          else line.quaternion.identity();
          line.scale.setScalar(length);
        }
      }
    },
    dispose() {
      for (const line of Object.values(lines)) {
        line.removeFromParent();line.geometry.dispose();line.material.dispose();
      }
    }
  };
}

export function bindModelControls(view,editor,hud,toolRef,spaceRef,setMenu,marqueeEl,snapMarkerEl) {
  const {model,selection,part,setSelection,change}=editor;
  const {scene,canvas,controls,objects,request}=view;
  const {parts}=model;
  const {editing,kind}=selection;
  const cages=new Map();
  for (const i of selection.objects) {
    if (parts[i]?.visible) cages.set(i,createCage(scene,parts[i],selection));
  }
  const cage=cages.get(part);
  const guide=guides(scene);
  const mouse=view.mouse;
  const snap=!editing ? createPartVertexSnap({view,parts,selection,objects,cages,hud,marker:snapMarkerEl,guide,spaceRef,request}) : null;
  let modal=null, press=null, rightPress=null, marquee=null;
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
  function flashNotice(text) {
    if (!text || modal) return;
    clearTimeout(hud._noticeTimer);
    hud.dataset.mode="notice";
    hud.textContent=text;
    hud._noticeTimer=setTimeout(()=>{
      if (hud.isConnected && hud.dataset.mode==="notice") {
        hud.textContent="";
        delete hud.dataset.mode;
      }
    },1800);
  }
  function clearNotice() {
    clearTimeout(hud._noticeTimer);
    if (!modal && hud.dataset.mode==="notice") {
      hud.textContent="";
      delete hud.dataset.mode;
    }
  }
  function viewDirLocal(partObj) {
    const zUp=!!view.camera.userData.zUp;
    view.camera.updateMatrixWorld();
    const camDisplay=view.camera.getWorldDirection(new THREE.Vector3()).negate();
    const camWorld=displayPoint(camDisplay,zUp);
    const invRot=new THREE.Matrix3().setFromMatrix4(partMatrix(partObj)).transpose();
    return camWorld.applyMatrix3(invRot).normalize().toArray();
  }
  function cursorToLocalPoint(partObj,mx,my,rect) {
    const zUp=!!view.camera.userData.zUp;
    view.camera.updateMatrixWorld();
    const frame=partMatrix(partObj);
    const ids=vertexIds(partObj.editableMesh,selection);
    const anchor=new THREE.Vector3();
    if (ids.size) {
      for (const id of ids) anchor.add(new THREE.Vector3().fromArray(partObj.editableMesh.vertices[id]));
      anchor.divideScalar(ids.size).applyMatrix4(frame);
    } else {
      anchor.set(partObj.x,partObj.y,partObj.z);
    }
    const anchorDisplay=displayPoint(anchor.clone(),zUp);
    const ray=new THREE.Raycaster();
    ray.setFromCamera({x:2*mx/rect.width-1,y:1-2*my/rect.height},view.camera);
    const planeNormal=view.camera.getWorldDirection(new THREE.Vector3()).negate();
    const plane=new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal,anchorDisplay);
    const hitDisplay=new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane,hitDisplay)) return null;
    const hitWorld=displayPoint(hitDisplay,zUp);
    return hitWorld.applyMatrix4(frame.clone().invert()).toArray();
  }
  function applyMeshEdit(result,fallbackMessage) {
    if (!result) {
      if (fallbackMessage) flashNotice(fallbackMessage);
      return false;
    }
    const next=parts.slice();
    next[part]={...parts[part],editableMesh:result.mesh};
    change({parts:next},{...selection,...result.selection});
    if (result.message) flashNotice(result.message);
    return true;
  }
  function runEditAction(action,payload={}) {
    if (["g","r","s","e","i","b"].includes(action)) {
      setMenu?.(null);
      start(action);
      return;
    }
    if (!editing || modal) return;
    const currentPart=parts[part];
    const mesh=currentPart?.editableMesh;
    if (!mesh) return;
    if (action==="open_delete_menu") {
      setMenu?.({kind:"delete",x:payload.x ?? mouse.x,y:payload.y ?? mouse.y,anchor:payload.anchor});
      return;
    }
    if (action==="open_merge_menu") {
      setMenu?.({kind:"merge",x:payload.x ?? mouse.x,y:payload.y ?? mouse.y,anchor:payload.anchor});
      return;
    }
    setMenu?.(null);
    if (action==="add_vertex") {
      const ids=vertexIds(mesh,selection);
      const pos=[0,0,0];
      if (ids.size) {
        for (const id of ids) {
          const v=mesh.vertices[id];
          pos[0]+=v[0]; pos[1]+=v[1]; pos[2]+=v[2];
        }
        pos[0]/=ids.size; pos[1]/=ids.size; pos[2]/=ids.size;
      }
      applyMeshEdit(addVertex(mesh,pos),"정점을 추가할 수 없습니다");
      return;
    }
    if (action==="extrude_cursor") {
      const rect=payload.rect ?? canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const localPt=cursorToLocalPoint(currentPart,payload.x ?? mouse.x,payload.y ?? mouse.y,rect);
      if (!localPt) return;
      applyMeshEdit(extrudeToPoint(mesh,selection,localPt),"커서 위치에 정점을 추가할 수 없습니다");
      return;
    }
    if (action==="make_edge_face") {
      applyMeshEdit(
        makeEdgeFace(mesh,selection,currentPart.materialSlot ?? 0,viewDirLocal(currentPart)),
        "선택 요소로 선 또는 면을 만들 수 없습니다 (정점 2개=선, 3개+=면)"
      );
      return;
    }
    if (action==="connect_or_subdivide") {
      if (kind==="Vertex") {
        const connected=connectVertexPath(mesh,selection);
        if (connected) { applyMeshEdit(connected); return; }
      }
      applyMeshEdit(subdivideEdges(mesh,selection),"분할할 면 또는 세분화할 선을 선택하세요");
      return;
    }
    if (action==="subdivide") {
      applyMeshEdit(subdivideEdges(mesh,selection),"세분화할 선 또는 면을 선택하세요");
      return;
    }
    if (action==="delete") {
      applyMeshEdit(deleteElements(mesh,selection,payload.mode),"삭제할 요소가 없습니다");
      return;
    }
    if (action==="delete_context") {
      const mode=kind==="Vertex" ? "vertices" : kind==="Edge" ? "only_edges_faces" : "only_faces";
      applyMeshEdit(deleteElements(mesh,selection,mode),"삭제할 요소를 선택하세요");
      return;
    }
    if (action==="merge") {
      applyMeshEdit(
        mergeVertices(mesh,selection,payload.mode,payload.distance),
        payload.mode==="distance" ? "지정 거리 내에 병합할 중복 정점이 없습니다" : "합칠 정점을 2개 이상 선택하세요"
      );
      return;
    }
    if (action==="dissolve_context") {
      const result=kind==="Vertex"
        ? dissolveVertices(mesh,selection)
        : kind==="Edge"
          ? dissolveEdges(mesh,selection,{useVerts:true})
          : dissolveFaces(mesh,selection,{useVerts:true});
      applyMeshEdit(result,"선택한 요소를 디졸브할 수 없습니다");
      return;
    }
    if (action==="dissolve") {
      const m=payload.mode;
      const result=m==="vertices"
        ? dissolveVertices(mesh,selection)
        : m==="edges"
          ? dissolveEdges(mesh,selection,{useVerts:true})
          : m==="faces"
            ? dissolveFaces(mesh,selection,{useVerts:true})
            : limitedDissolve(mesh,selection,payload.angle ?? 5);
      applyMeshEdit(result,"디졸브할 수 있는 요소가 없습니다");
    }
  }
  function renderPreview() {
    snap?.draw();
    if (!modal?.dirty) return;
    modal.dirty=false;
    const result=modal.preview.update(modal.delta);
    if (!modal.topology) view.updateHelpers();
    else if (!result && !modal.delta.identity) hud.textContent=modal.delta.hud+" · 적용할 수 없는 방향 또는 요소";
    else if (result && result.amount<modal.delta.width) hud.textContent=modal.delta.widthLabel(result.amount);
  }
  view.beforeDraw=renderPreview;
  function refresh() {
    modal.delta=modal.operation.update(mouse);
    modal.dirty=true;
    hud.textContent=modal.delta.hud;
    guide.show(modal.delta.guide,modal.target.pivot,view.camera.far/2,modal.delta.guideQuat);
    request();
  }
  function start(mode) {
    const topology=["e","i","b"].includes(mode);
    if (modal || (topology && (!editing || !cage || (mode==="i" && kind!=="Face")))) return;
    const target=transformTarget(parts,selection);
    if (!target) return;
    const rect=canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    controls.enabled=false;
    press=null;
    rightPress=null;
    cancelMarquee();
    clearNotice();
    setMenu?.(null);
    const normal=mode==="e" ? extrusionNormal(parts[part],selection) : null;
    const space=spaceRef?.current==="local" ? "local" : "world";
    modal={target,mode,topology,operation:createTransform(target,mode,view.camera,rect,{...mouse},normal,space),
      preview:topology ? topologyPreview(view,cage,parts[part],part,selection,mode) : beginPreview(target,objects,cages)};
    hud.dataset.mode=mode;
    canvas.style.cursor="crosshair";
    refresh();
  }
  function finish(commit=false) {
    if (!modal) return;
    if (commit && modal.topology) renderPreview();
    const {target,delta,preview,topology}=modal;
    modal=null;
    preview.restore();
    view.updateHelpers();
    controls.enabled=view.active;
    canvas.style.cursor="";
    guide.show([]);
    hud.textContent="";
    if (commit && topology) {
      const result=preview.result();
      if (result) {
        const next=parts.slice();
        next[part]={...parts[part],editableMesh:result.mesh};
        change({parts:next},{...selection,...result.selection});
      }
    } else if (commit && !delta.identity) {
      const next=transformedParts(target,delta);
      if (next!==parts) change({parts:next});
    }
    request();
  }
  function choose(id,shift) {
    const key=editing?"items":"objects";
    const ids=selection[key];
    const next=id==null ? [] : !shift ? [id] : ids.includes(id) ? ids.filter(i=>i!==id) : [...ids,id];
    setSelection({...selection,[key]:next});
  }
  function all() {
    if (!editing) {
      const objects=parts.flatMap((p,i)=>p.visible?[i]:[]);
      const visible=new Set(objects);
      const selected=selection.objects.filter(i=>visible.has(i));
      setSelection({...selection,objects:selected.length===objects.length?[]:[...new Set([...selected,...objects])]});
    } else if (cage) {
      const count=kind==="Vertex"?cage.points.count:kind==="Edge"?cage.edges.length:cage.mesh.faces.length;
      setSelection({...selection,items:selection.items.length===count?[]:Array.from({length:count},(_,i)=>i)});
    }
  }
  function keydown(event) {
    if (hasEditingFocus(event)) return;
    if (event.defaultPrevented || event.isComposing ||
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
        event.target.closest?.("input,textarea,select,[contenteditable=true],[role=dialog]")) return;
    const key=event.code?.startsWith("Key") ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
    const ctrl=event.ctrlKey || event.metaKey;
    const bevelKey=editing && key==="b" && !event.altKey;
    const dissolveKey=editing && !modal && ctrl && !event.altKey && !event.shiftKey && key==="x";
    if (dissolveKey) {
      if (!event.repeat) runEditAction("dissolve_context");
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!bevelKey && (ctrl || event.altKey)) {
      if (modal && ["z","y","s"].includes(key)) finish();
      return;
    }
    if (snap?.active) {
      if (key==="escape") snap.cancel();
      else if (snap.key(key)) { /* axis lock toggled */ }
      else if (snap.dragging || (!ctrl && !event.altKey && ["v","g","r","s"].includes(key))) {
        /* swallow transform keys while snapping */
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (modal) {
      if (key==="escape" || key==="enter") finish(key==="enter");
      else if (!event.repeat || key==="backspace" || /^[0-9]$/.test(key)) {
        modal.operation.key(key,event.shiftKey);
        refresh();
      }
    } else if (marquee && key==="escape") {
      cancelMarquee();
    } else if (event.repeat) return;
    else if (key==="tab") { setMenu?.(null); editor.mode(!editing); }
    else if (key==="v" && !editing && snap) {
      const rect=canvas.getBoundingClientRect();
      clearNotice();
      press=null;
      rightPress=null;
      cancelMarquee();
      if (!snap.start(rect.left+mouse.x,rect.top+mouse.y)) return;
    }
    else if (key==="a" && event.shiftKey && editing) runEditAction("add_vertex");
    else if (key==="a") all();
    else if (editing && /^[123]$/.test(key)) {
      const next=["Vertex","Edge","Face"][Number(key)-1];
      if (next!==kind) { setMenu?.(null); setSelection({...selection,kind:next,items:[]}); }
    } else if (editing && key==="f" && selection.items.length>0) runEditAction("make_edge_face");
    else if (editing && key==="j") runEditAction("connect_or_subdivide");
    else if (editing && key==="x") runEditAction("open_delete_menu");
    else if (editing && key==="delete") runEditAction("delete_context");
    else if (editing && key==="m") runEditAction("open_merge_menu");
    else if (["g","r","s"].includes(key) || (editing && ["e","i","b"].includes(key))) start(key);
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function pointer(event) {
    const rect=canvas.getBoundingClientRect();
    mouse.x=event.clientX-rect.left;
    mouse.y=event.clientY-rect.top;
    return rect;
  }
  function keyup(event) {
    if (!snap?.active) return;
    const key=event.code?.startsWith("Key") ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
    if (key==="v") snap.release();
  }
  function down(event) {
    if (event.target!==canvas) {finish();snap?.cancel();return;}
    if (snap?.active) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.button===2) snap.cancel();
      else if (event.button===0 && !snap.dragging) snap.begin(event);
      return;
    }
    if (modal) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.button!==1) finish(event.button===0);
      return;
    }
    pointer(event);
    if (event.button===0) {
      canvas.focus({preventScroll:true});
      press={...mouse,shiftKey:event.shiftKey,pointerId:event.pointerId};
    } else if (event.button===2) {
      if (marquee) { cancelMarquee(); press=null; return; }
      if (editing && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
        canvas.focus({preventScroll:true});
        rightPress={...mouse};
      }
    }
  }
  function move(event) {
    if (snap?.active) {
      pointer(event);
      if (snap.dragging && (event.buttons&2)) { snap.cancel(); return; }
      snap.track(event);
      return;
    }
    if (!modal && !marquee && event.target!==canvas) return;
    pointer(event);
    if (marquee && marquee.pointerId===event.pointerId) {
      marquee.endX=mouse.x;
      marquee.endY=mouse.y;
      drawMarquee();
      return;
    }
    if (press && editing && cage && !modal && (event.buttons&1) && Math.hypot(mouse.x-press.x,mouse.y-press.y)>4) {
      marquee={
        startX:press.x,
        startY:press.y,
        endX:mouse.x,
        endY:mouse.y,
        shiftKey:press.shiftKey,
        pointerId:press.pointerId
      };
      press=null;
      try { canvas.setPointerCapture?.(marquee.pointerId); } catch {}
      drawMarquee();
      return;
    }
    if (press && Math.hypot(mouse.x-press.x,mouse.y-press.y)>5) press=null;
    if (rightPress && Math.hypot(mouse.x-rightPress.x,mouse.y-rightPress.y)>5) rightPress=null;
    if (modal) refresh();
  }
  function up(event) {
    if (snap?.active) {
      if (event.button===0 && snap.dragging) {
        const next=snap.finish(event);
        if (next) change({parts:next});
      }
      return;
    }
    if (marquee && event.button===0 && marquee.pointerId===event.pointerId) {
      const boxState=marquee;
      const rect=pointer(event);
      boxState.endX=mouse.x;
      boxState.endY=mouse.y;
      cancelMarquee();
      if (!modal && editing && cage && rect.width && rect.height) {
        const selRect={
          minX:Math.min(boxState.startX,boxState.endX),
          maxX:Math.max(boxState.startX,boxState.endX),
          minY:Math.min(boxState.startY,boxState.endY),
          maxY:Math.max(boxState.startY,boxState.endY)
        };
        const isCrossing=boxState.endX<boxState.startX;
        const matched=pickMarquee(view.camera,cage,selection,selRect,rect,isCrossing);
        const next=boxState.shiftKey ? [...new Set([...selection.items,...matched])] : matched;
        setSelection({...selection,items:next});
      }
      return;
    }
    if (event.button===2 && rightPress) {
      const startPt=rightPress;
      rightPress=null;
      if (event.target===canvas && !modal && editing) {
        const rect=pointer(event);
        if (Math.hypot(mouse.x-startPt.x,mouse.y-startPt.y)<=5) {
          runEditAction("extrude_cursor",{x:mouse.x,y:mouse.y,rect});
        }
      }
      return;
    }
    if (!press || event.button!==0) return;
    press=null;
    if (event.target!==canvas || modal) return;
    const rect=pointer(event);
    choose(pick(view.camera,objects,cage,selection,mouse,rect),event.shiftKey);
  }
  function mousedown(event) {
    if (event.button===2 && snap?.dragging) { event.preventDefault(); snap.cancel(); }
  }
  function cancel() {press=null;rightPress=null;cancelMarquee();snap?.cancel();finish();}
  function lostCapture() {cancelMarquee(); if (snap?.dragging) snap.cancel();}
  function wheel(event) {
    if (modal?.mode!=="b") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    modal.operation.scroll(-Math.sign(event.deltaY));
    refresh();
  }
  toolRef.current=runEditAction;
  canvas.addEventListener("wheel",wheel,{capture:true,passive:false});
  canvas.addEventListener("mousedown",mousedown,true);
  canvas.addEventListener("lostpointercapture",lostCapture);
  const listeners={keydown,keyup,pointerdown:down,pointermove:move,pointerup:up,pointercancel:cancel,blur:cancel};
  for (const [type,fn] of Object.entries(listeners)) window.addEventListener(type,fn,type!=="blur");
  request();
  return ()=>{
    toolRef.current=null;
    canvas.removeEventListener("wheel",wheel,true);
    canvas.removeEventListener("mousedown",mousedown,true);
    canvas.removeEventListener("lostpointercapture",lostCapture);
    for (const [type,fn] of Object.entries(listeners)) window.removeEventListener(type,fn,type!=="blur");
    cancel();
    snap?.dispose();
    view.beforeDraw=null;
    guide.dispose();
    cages.forEach(c=>c.dispose());
    request();
  };
}
