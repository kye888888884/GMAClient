import * as THREE from "three";
import { gmSpace } from "../models3d/gmSpace";
import { isCustom3dObject, isProp, valuesOf } from "./instances";
import { sceneAssets } from "./sceneAssets";

// Orthographic pass composited at the owning room layer's depth.
// Keep model assets across pan/zoom and reuse the previous pass on pointer hover.
export function createPlanRenderer(refresh,report,zUp=false) {
  const renderer=new THREE.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true});
  const scene=new THREE.Scene(),world=gmSpace(scene,zUp),camera=new THREE.OrthographicCamera();
  const light=new THREE.DirectionalLight(0xfff6e8,2);
  light.position.set(3,4,6);
  scene.add(light,new THREE.AmbientLight(0xffffff,1.4));
  const entries=new Map(),loaded=new Set(),rotation=new THREE.Euler(0,0,0,"ZXY");
  const scale=new THREE.Matrix4(),canvas=renderer.domElement;
  let disposed=false,lastLayer,lastView,lastPlane,lastModels,lastObjectMap,versions,sprites;
  function invalidate() { if (!disposed) {lastLayer=null;refresh();} }
  function handleContextLost(event) { event.preventDefault(); lastLayer=null; }
  const assets=sceneAssets(invalidate,report);
  canvas.addEventListener("webglcontextlost",handleContextLost,false);
  canvas.addEventListener("webglcontextrestored",invalidate);
  let previousLayers;
  function retain(layers,objectMap=null) {
    if (previousLayers===layers && lastObjectMap===objectMap) return;
    previousLayers=layers;
    const live=new Set();
    for (const layer of layers) for (const i of layer.instances??[]) if (isProp(i,objectMap)) live.add(i.name);
    for (const [id,root] of entries) if (!live.has(id)) {world.remove(root);entries.delete(id);}
  }
  function draw(ctx,layer,models,items,plane,view,width,height,dpr,objectMap=null) {
    const drawInPlan = i => isProp(i,objectMap) && !(plane==="XY" && isCustom3dObject(i,objectMap));
    if (!layer.instances.some(drawInPlan) || renderer.getContext().isContextLost()) return;
    const w=Math.ceil(width*Math.min(dpr,2)),h=Math.ceil(height*Math.min(dpr,2));
    if (w!==canvas.width || h!==canvas.height) {renderer.setSize(w,h,false);lastLayer=null;}
    if (sprites!==items) {
      sprites=items;
      versions=new Map(items.map(s=>[s.name,s.mtime]));
      lastLayer=null;
    }
    if (lastLayer!==layer || lastView!==view || lastPlane!==plane || lastModels!==models || lastObjectMap!==objectMap) {
      lastLayer=layer;lastView=view;lastPlane=plane;lastModels=models;lastObjectMap=objectMap;
      assets.retain(models);
      loaded.clear();
      for(const root of entries.values()) root.visible=false;
      let depth=10000;
      const rad=-Math.PI/180;
      for(const instance of layer.instances) {
        if (!drawInPlan(instance)) continue;
        const values=valuesOf(instance,zUp,objectMap),model=models.get(values.model);
        if (!model) continue;
        let root=entries.get(instance.name);
        if (!root) {
          root=new THREE.Group();root.matrixAutoUpdate=false;
          entries.set(instance.name,root);world.add(root);
        }
        root.visible=true;
        if (root.userData.model!==model) {
          root.userData.model=model;
          assets.attach(root,model,versions,()=>{});
        }
        rotation.set(values.rotX*rad,values.rotY*rad,(instance.rotation??0)*rad,"ZXY");
        scale.makeScale(instance.scaleX??1,instance.scaleY??1,values.scaleZ);
        root.matrix.makeRotationFromEuler(rotation).multiply(scale).setPosition(instance.x,instance.y,values.z);
        root.matrixWorldNeedsUpdate=true;
        if (root.userData.loaded) loaded.add(instance.name);
        const extent=Math.max(1,...(model.bounds??[]).map(Math.abs))*3;
        const distance=plane==="YZ"?instance.x:plane==="XZ"?instance.y:values.z;
        depth=Math.max(depth,Math.abs(distance)+extent*Math.max(1,Math.abs(instance.scaleX??1),Math.abs(instance.scaleY??1),Math.abs(values.scaleZ)));
      }
      const horizontal=plane==="XZ";
      camera.left=-width/(2*view.zoom);camera.right=-camera.left;
      camera.top=height/(2*view.zoom);camera.bottom=-camera.top;
      camera.near=0.1;camera.far=depth*2+2;
      if (zUp && horizontal) {
        camera.position.set(view.x,-depth-1,-view.y);camera.up.set(0,0,1);camera.lookAt(view.x,0,-view.y);
      } else if (zUp && plane==="YZ") {
        camera.position.set(-depth-1,-view.x,-view.y);camera.up.set(0,0,1);camera.lookAt(0,-view.x,-view.y);
      } else if (horizontal) {
        camera.position.set(view.x,depth+1,view.y); camera.up.set(0,0,-1);camera.lookAt(view.x,0,view.y);
      } else if (plane==="YZ") {
        // From -X, screen right is world +Z (GameMaker -Z).
        camera.position.set(-depth-1,-view.y,view.x);camera.up.set(0,1,0);camera.lookAt(0,-view.y,view.x);
      } else {
        camera.position.set(view.x,-view.y,depth+1);camera.up.set(0,1,0);camera.lookAt(view.x,-view.y,0);
      }
      camera.updateProjectionMatrix();
      renderer.render(scene,camera);
    }
    ctx.drawImage(canvas,0,0,width,height);
    return loaded;
  }
  return {draw,retain,dispose(){
    disposed=true;canvas.removeEventListener("webglcontextlost",handleContextLost,false);canvas.removeEventListener("webglcontextrestored",invalidate);
    assets.dispose();renderer.dispose();renderer.forceContextLoss();
  }};
}
