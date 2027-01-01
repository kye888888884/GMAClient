import * as THREE from "three";
import { drawRoomPath, editableGraphic } from "../../utils/roomGraphics";
import { drawFloorLayer } from "./floor";
import { isSpatial } from "./instances";

const identity=(x,y)=>({x,y});
const number=(value,fallback=0)=>Number.isFinite(Number(value))?Number(value):fallback;

// Even on a designated 3D layer, ordinary objects have only a placeholder
// box. Replace that proxy with the sprite, never an actual model or camera.
export function isFlatInstance(instance,objects,mappings) {
  const name=instance.objectId?.name;
  return !isSpatial(instance,objects) && !mappings?.[name]?.model && !objects.get(name)?.model3dDefaults?.model;
}

function includeSprite(bounds,asset,meta) {
  const angle=-number(asset.rotation)*Math.PI/180;
  const cos=Math.cos(angle),sin=Math.sin(angle);
  for (const x of [0,meta.width]) for (const y of [0,meta.height]) {
    const u=(x-number(meta.origin?.x))*number(asset.scaleX,1);
    const v=(y-number(meta.origin?.y))*number(asset.scaleY,1);
    bounds.expandByPoint({x:number(asset.x)+cos*u-sin*v,y:number(asset.y)+sin*u+cos*v});
  }
}

// Composite equal-depth layers in the room editor's draw order. Cropping to
// their actual footprints also retains objects extending beyond the room.
function collect(p,objects,width,height) {
  const groups=new Map();
  for (const layer of p.floorLayers) {
    if (layer.visible===false) continue;
    const z=number(layer.depth);
    if (!groups.has(z)) groups.set(z,{z,bounds:new THREE.Box2(),draws:[]});
    const {bounds,draws}=groups.get(z);
    function graphic(asset) {
      includeSprite(bounds,asset,p.graphics.metrics(asset));
      draws.push(ctx=>p.graphics.draw(ctx,asset,identity,1));
    }
    if (layer.resourceType==="GMRInstanceLayer") {
      for (const instance of layer.instances??[]) {
        if (!isFlatInstance(instance,objects,p.objectMappings)) continue;
        const sprite=objects.get(instance.objectId?.name)?.spriteName;
        if (sprite) {
          graphic({...instance,spriteId:{name:sprite},headPosition:instance.imageIndex??0});
        } else {
          includeSprite(bounds,instance,{width:32,height:32});
          draws.push(ctx=>{
            ctx.save();
            ctx.translate(instance.x,instance.y);
            ctx.rotate(-number(instance.rotation)*Math.PI/180);
            ctx.scale(number(instance.scaleX,1),number(instance.scaleY,1));
            p.drawObjectIcon(ctx);
            ctx.restore();
          });
        }
      }
    } else if (layer.resourceType==="GMRAssetLayer") {
      for (const asset of layer.assets??[]) {
        if (editableGraphic(asset)) graphic(asset);
        else if (asset.text) {
          const x=number(asset.x),y=number(asset.y);
          bounds.expandByPoint({x,y:y-14});
          bounds.expandByPoint({x:x+asset.text.length*12,y:y+4});
          draws.push(ctx=>{
            ctx.fillStyle="#e5dfaf";
            ctx.font="11px sans-serif";
            ctx.fillText(asset.text,x,y);
          });
        }
      }
    } else if (layer.resourceType==="GMRPathLayer" && layer.pathId) {
      const path=p.resources.get("paths",layer.pathId.name);
      if (!path?.line?.length) continue;
      const box=new THREE.Box2().setFromPoints(path.line).expandByScalar(24);
      bounds.union(box);
      draws.push(ctx=>drawRoomPath(ctx,path,layer.colour,identity));
    } else if ((layer.resourceType==="GMRTileLayer" && layer.tilesetId?.name) ||
               (layer.resourceType==="GMRBackgroundLayer" && layer.spriteId?.name)) {
      // A solid room clear colour at positive Z would cover the entire scene.
      const source=layer.resourceType==="GMRBackgroundLayer" ? {...layer,colour:0} : layer;
      bounds.expandByPoint({x:0,y:0});
      bounds.expandByPoint({x:width,y:height});
      draws.push(ctx=>drawFloorLayer(ctx,source,{width,height,roomWidth:width,roomHeight:height,
        view:{zoom:1},topLeft:{x:0,y:0},worldToScreen:identity,screenToWorld:identity,
        cssWidth:width,cssHeight:height,tileSetItems:p.tilesets,getSpriteImage:p.image,abgrToCss:p.abgrToCss}));
    }
  }
  return [...groups.values()].filter(group=>group.draws.length && !group.bounds.isEmpty());
}

function makePlane(world,z,w,h) {
  const canvas=document.createElement("canvas");
  canvas.width=w;
  canvas.height=h;
  const texture=new THREE.CanvasTexture(canvas);
  texture.flipY=false;
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.magFilter=THREE.NearestFilter;
  texture.minFilter=THREE.LinearFilter;
  texture.generateMipmaps=false;
  const material=new THREE.MeshBasicMaterial({map:texture,side:THREE.DoubleSide,transparent:true,
    depthWrite:false,alphaTest:1/255,forceSinglePass:true});
  const plane=new THREE.Mesh(new THREE.PlaneGeometry(),material);
  plane.name="2D · Depth "+z;
  // Direct child of GM space, independent of the XY/XZ placement surface.
  world.add(plane);
  return {canvas,plane,texture,dispose(){
    plane.removeFromParent();
    plane.geometry.dispose();
    material.dispose();
    texture.dispose();
    canvas.width=canvas.height=1;
  }};
}

export function createAssetPlanes(world) {
  const planes=new Map();
  let previous=[];
  function dispose() {
    for (const entry of planes.values()) entry.dispose();
    planes.clear();
    previous=[];
  }
  function update(p,objects,width,height) {
    if (!p.show2d) {
      if (previous.length) dispose();
      return;
    }
    const inputs=[p.floorLayers,p.tilesets,p.objectMappings,objects,p.revision,p.resources.revision,width,height];
    if (inputs.every((value,i)=>value===previous[i])) return;
    previous=inputs;
    const groups=collect(p,objects,width,height);
    const live=new Set(groups.map(group=>group.z));
    for (const [z,entry] of planes) if (!live.has(z)) {
      entry.dispose();
      planes.delete(z);
    }
    // Cap total backing pixels as well as the per-texture dimension.
    let pixels=0;
    for (const {bounds} of groups) {
      bounds.min.floor();
      bounds.max.ceil();
      pixels+=Math.max(1,bounds.max.x-bounds.min.x)*Math.max(1,bounds.max.y-bounds.min.y);
    }
    const scale=Math.min(1,Math.sqrt(16*1024*1024/pixels));
    for (const {z,bounds,draws} of groups) {
      const x=bounds.min.x,y=bounds.min.y;
      const w=Math.max(1,bounds.max.x-x),h=Math.max(1,bounds.max.y-y);
      const ratio=Math.min(scale,4096/Math.max(w,h));
      const cw=Math.max(1,Math.round(w*ratio)),ch=Math.max(1,Math.round(h*ratio));
      let entry=planes.get(z);
      if (!entry || entry.canvas.width!==cw || entry.canvas.height!==ch) {
        entry?.dispose();
        entry=makePlane(world,z,cw,ch);
        planes.set(z,entry);
      }
      const {canvas,plane,texture}=entry;
      plane.position.set(x+w/2,y+h/2,z);
      plane.scale.set(w,h,1);
      const ctx=canvas.getContext("2d");
      ctx.resetTransform();
      ctx.clearRect(0,0,cw,ch);
      ctx.imageSmoothingEnabled=false;
      ctx.scale(cw/w,ch/h);
      ctx.translate(-x,-y);
      for (const draw of draws) draw(ctx);
      texture.needsUpdate=true;
    }
  }
  function includeBounds(add) {
    for (const {plane} of planes.values()) {
      const {x,y,z}=plane.position;
      add(x-plane.scale.x/2,y-plane.scale.y/2,z);
      add(x+plane.scale.x/2,y+plane.scale.y/2,z);
    }
  }
  return {update,includeBounds,dispose};
}
