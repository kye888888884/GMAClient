export const PROP = "obj_gma_3d_prop";
export const CAMERA = "obj_gma_3d_camera";
export const isCamera = instance => instance?.objectId?.name === CAMERA;
export const isProp = instance => instance?.objectId?.name === PROP ||
  instance?.properties?.some(p=>p.propertyId?.name === "model");
export const isSpatial = instance => isCamera(instance) || isProp(instance);

export function valuesOf(instance,zUp=false) {
  const result = isCamera(instance)
    ? {z:zUp?256:-256,yaw:zUp?0:180,pitch:zUp?-45:0,fov:60,znear:1,zfar:16000,autoApply:true,useSurface:false}
    : {model:"",z:0,rotX:0,rotY:0,scaleZ:1,collider:instance.objectId?.name===PROP?"aabb":"none"};
  for (const prop of instance.properties ?? []) {
    const key = prop.propertyId?.name;
    if (!Object.hasOwn(result,key)) continue;
    if (key === "model" || key === "collider") result[key] = prop.value;
    else if (key === "autoApply" || key === "useSurface") result[key] = !["0","false"].includes(String(prop.value).toLowerCase());
    else if (Number.isFinite(Number(prop.value))) result[key] = Number(prop.value);
  }
  return result;
}

const direct = new Set(["x","y","scaleX","scaleY","rotation"]);
export function patchSpatial(instance, patch, initialize = false, zUp = false) {
  const next = {...instance};
  const props = [...(instance.properties ?? [])];
  const current = valuesOf(instance,zUp);
  let changed = false;
  for (const [key,value] of Object.entries(patch)) {
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    if (direct.has(key)) {
      if (value === instance[key]) continue;
      next[key] = value;
    } else {
      // Reclassifying a layer does not declare any properties on ordinary 2D objects.
      if (!isSpatial(instance)) continue;
      // Keep default placements compatible with camera objects installed before v3.
      if (initialize && key==="useSurface" && !value) continue;
      // Inherit the v4 default. Older prop templates don't declare this property.
      if (key==="collider" && (instance.objectId?.name!==PROP || (initialize && value==="aabb") ||
          !["none","aabb","mesh"].includes(value))) continue;
      if (!Object.hasOwn(current,key) || (!initialize && current[key] === value)) continue;
      const i = props.findIndex(p=>p.propertyId?.name === key);
      if (i >= 0) props[i] = {...props[i],value:String(value)};
      else {
        const {name,path} = instance.objectId;
        props.push({
          "$GMOverriddenProperty":"v1", "%Name":"", name:"",
          objectId:{name,path}, propertyId:{name:key,path},
          resourceType:"GMOverriddenProperty", resourceVersion:"2.0", value:String(value)
        });
      }
      next.properties = props;
    }
    changed = true;
  }
  return changed ? next : instance;
}

// Coordinates in the orthographic editor, increasing right and down.
// XY is always the native GameMaker room, independent of the 3D floor.
export function projectPoint(x,y,z,plane,zUp=false) {
  if (plane==="XZ") return {x,y:-z};
  if (plane==="YZ") return zUp ? {x:y,y:-z} : {x:-z,y};
  return {x,y};
}

export function placementOnPlane({x,y},plane,camera=false,zUp=false) {
  if (plane==="XZ") return {x,y:0,z:-y};
  if (plane==="YZ") return zUp ? {x:0,y:x,z:-y} : {x:0,y,z:-x};
  return {x,y,z:camera ? (zUp?256:-256) : 0};
}

// Screen axes, scale and signed rotation. The same mapping drives inverse edits.
function mapping(plane,zUp,camera) {
  if (plane==="XZ") return ["x","z","scaleX","scaleZ",camera?(zUp?"pitch":"yaw"):"rotY",1,-1,1];
  if (plane==="YZ") return zUp
    ? ["y","z","scaleY","scaleZ",camera?"pitch":"rotX",1,-1,-1]
    : ["z","y","scaleZ","scaleY",camera?"pitch":"rotX",-1,1,1];
  if (zUp && camera) return ["x","y","scaleX","scaleY","yaw",1,1,-1];
}

export function planePose(instance,plane,zUp=false) {
  const map=mapping(plane,zUp,isCamera(instance));
  if (!map || !isSpatial(instance)) return instance;
  const [u,v,su,sv,r,a,b,c]=map;
  const p={...instance,...valuesOf(instance,zUp)};
  return {...instance,x:a*p[u],y:b*p[v],scaleX:p[su]??1,scaleY:p[sv]??1,rotation:c*(p[r]??0)};
}

export function patchPlane(instance,patch,plane,zUp=false) {
  const map=mapping(plane,zUp,isCamera(instance));
  if (!map || !isSpatial(instance)) return {...instance,...patch};
  const [u,v,su,sv,r,a,b,c]=map;
  const {x,y,scaleX,scaleY,rotation,...fields}=patch;
  if (x!=null) fields[u]=a*x;
  if (y!=null) fields[v]=b*y;
  if (scaleX!=null) fields[su]=scaleX;
  if (scaleY!=null) fields[sv]=scaleY;
  if (rotation!=null) fields[r]=isCamera(instance) && r==="pitch" ? Math.max(-89.99,Math.min(89.99,c*rotation)) : c*rotation;
  return patchSpatial(instance,fields,false,zUp);
}

// GM matrix_build: rotate Y, X, Z, then apply world-axis scale and translation.
export function visitBounds(instance,models,visit,zUp=false) {
  const {model,z,rotX=0,rotY=0,scaleZ=1}=valuesOf(instance,zUp);
  const box=models.get(model)?.bounds??[-16,-16,-16,16,16,16];
  const rad=-Math.PI/180;
  const cx=Math.cos(rotX*rad),sx=Math.sin(rotX*rad),cy=Math.cos(rotY*rad),sy=Math.sin(rotY*rad);
  const angle=(instance.rotation??0)*rad,cz=Math.cos(angle),sz=Math.sin(angle);
  for(let i=0;i<8;i++){
    const x=box[i&1?3:0],y=box[i&2?4:1],h=box[i&4?5:2];
    const u=x*cy+h*sy,w=h*cy-x*sy,v=y*cx-w*sx;
    visit(instance.x+(u*cz-v*sz)*(instance.scaleX??1),
      instance.y+(u*sz+v*cz)*(instance.scaleY??1),z+(y*sx+w*cx)*scaleZ);
  }
}

export function footprint(instance,models,plane="XY",zUp=false) {
  const pose=planePose(instance,plane,zUp), angle=(pose.rotation??0)*Math.PI/180;
  const c=Math.cos(angle),s=Math.sin(angle),kx=pose.scaleX||1,ky=pose.scaleY||1;
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  visitBounds(instance,models,(x,y,z)=>{
    const point=projectPoint(x,y,z,plane,zUp);
    const dx=point.x-pose.x,dy=point.y-pose.y;
    const u=(dx*c-dy*s)/kx,v=(dx*s+dy*c)/ky;
    left=Math.min(left,u); right=Math.max(right,u);
    top=Math.min(top,v); bottom=Math.max(bottom,v);
  },zUp);
  const width=Math.max(8/Math.abs(kx),right-left),height=Math.max(8/Math.abs(ky),bottom-top);
  return {width,height,xorigin:(width-left-right)/2,yorigin:(height-top-bottom)/2};
}

export function drawSpatial(ctx,instance,models,screen,zoom,plane,rendered,label,zUp=false) {
  const camera=isCamera(instance);
  if (rendered && !label) return;
  const pose=planePose(instance,plane,zUp);
  ctx.save();
  ctx.translate(screen.x,screen.y);
  if (!rendered) {
    const box=footprint(instance,models,plane,zUp);
    ctx.save();
    ctx.rotate(-pose.rotation*Math.PI/180 || 0);
    ctx.scale((pose.scaleX??1)*zoom,(pose.scaleY??1)*zoom);
    ctx.beginPath();
    ctx.rect(-box.xorigin,-box.yorigin,box.width,box.height);
    ctx.restore();
    ctx.fillStyle=camera?"#ffbf5938":"#38bfb947";
    ctx.strokeStyle=camera?"#ffc67b":"#70e4dc";
    ctx.lineWidth=1.5;
    ctx.fill();ctx.stroke();
    if (camera) {
      const {yaw,pitch}=valuesOf(instance,zUp);
      const a=yaw*Math.PI/180,b=pitch*Math.PI/180;
      const forward=Math.cos(a)*Math.cos(b),rise=Math.sin(b);
      const f=projectPoint(Math.sin(a)*Math.cos(b),zUp?-forward:-rise,zUp?rise:-forward,plane,zUp);
      ctx.save();
      ctx.fillStyle="#ffc67b";ctx.beginPath();
      if (Math.hypot(f.x,f.y)<0.001) ctx.arc(0,0,4,0,Math.PI*2);
      else {
        ctx.rotate(Math.atan2(f.y,f.x));
        ctx.moveTo(-6,-6);ctx.lineTo(-6,6);ctx.lineTo(8,0);
      }
      ctx.fill();ctx.restore();
    }
  }
  if (label) {
    const values=valuesOf(instance,zUp);
    const hidden=plane==="XZ"?"Y "+instance.y:plane==="YZ"?"X "+instance.x:"Z "+values.z;
    const caption=(camera?"Camera":values.model||"3D Prop")+"  ·  "+hidden;
    ctx.font="bold 11px sans-serif";
    const w=ctx.measureText(caption).width+12;
    ctx.fillStyle="#19252deb";ctx.fillRect(-w/2,-31,w,18);
    ctx.fillStyle="#ecffff";ctx.textAlign="center";ctx.textBaseline="middle";
    ctx.fillText(caption,0,-22);
  }
  ctx.restore();
}
