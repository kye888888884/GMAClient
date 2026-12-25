import { hasEditingFocus } from "../../utils/editorKeys";
import * as THREE from "three";
import { createCage, beginPreview, pick } from "./meshOverlay.js";
import { axes, createTransform, transformedParts, transformTarget } from "./transform.js";
import { extrusionNormal, topologyPreview } from "./topologyPreview.js";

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

export function bindModelControls(view,editor,hud,toolRef,spaceRef) {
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
  let modal=null, press=null;
  function renderPreview() {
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
      setSelection({...selection,objects:selection.objects.length===objects.length?[]:objects});
    } else if (cage) {
      const count=kind==="Vertex"?cage.points.count:kind==="Edge"?cage.edges.length:cage.mesh.faces.length;
      setSelection({...selection,items:selection.items.length===count?[]:Array.from({length:count},(_,i)=>i)});
    }
  }
  function keydown(event) {
    if (hasEditingFocus(event)) return;
    if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]") ||
        event.target.closest?.("input,textarea,select,[contenteditable=true],[role=dialog]")) return;
    const key=event.code?.startsWith("Key") ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
    const bevelKey=editing && key==="b" && !event.altKey;
    if (!bevelKey && (event.ctrlKey || event.metaKey || event.altKey)) {
      if (modal && ["z","y","s"].includes(key)) finish();
      return;
    }
    if (modal) {
      if (key==="escape" || key==="enter") finish(key==="enter");
      else if (!event.repeat || key==="backspace" || /^[0-9]$/.test(key)) {
        modal.operation.key(key,event.shiftKey);
        refresh();
      }
    } else if (event.repeat) return;
    else if (key==="tab") editor.mode(!editing);
    else if (key==="a") all();
    else if (editing && /^[123]$/.test(key)) {
      const next=["Vertex","Edge","Face"][Number(key)-1];
      if (next!==kind) setSelection({...selection,kind:next,items:[]});
    } else if (["g","r","s"].includes(key) || (editing && ["e","i","b"].includes(key))) start(key);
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
  function down(event) {
    if (event.target!==canvas) {finish();return;}
    if (modal) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.button!==1) finish(event.button===0);
      return;
    }
    pointer(event);
    if (event.button===0) {
      canvas.focus({preventScroll:true});
      press={...mouse};
    }
  }
  function move(event) {
    if (!modal && event.target!==canvas) return;
    pointer(event);
    if (press && Math.hypot(mouse.x-press.x,mouse.y-press.y)>5) press=null;
    if (modal) refresh();
  }
  function up(event) {
    if (!press || event.button!==0) return;
    press=null;
    if (event.target!==canvas || modal) return;
    const rect=pointer(event);
    choose(pick(view.camera,objects,cage,selection,mouse,rect),event.shiftKey);
  }
  function cancel() {press=null;finish();}
  function wheel(event) {
    if (modal?.mode!=="b") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    modal.operation.scroll(-Math.sign(event.deltaY));
    refresh();
  }
  toolRef.current=start;
  canvas.addEventListener("wheel",wheel,{capture:true,passive:false});
  const listeners={keydown,pointerdown:down,pointermove:move,pointerup:up,pointercancel:cancel,blur:cancel};
  for (const [type,fn] of Object.entries(listeners)) window.addEventListener(type,fn,type!=="blur");
  request();
  return ()=>{
    toolRef.current=null;
    canvas.removeEventListener("wheel",wheel,true);
    for (const [type,fn] of Object.entries(listeners)) window.removeEventListener(type,fn,type!=="blur");
    cancel();
    view.beforeDraw=null;
    guide.dispose();
    cages.forEach(c=>c.dispose());
    request();
  };
}
