export const PROP = "obj_gma_3d_prop";
export const CAMERA = "obj_gma_3d_camera";
export const isCamera = instance => instance?.objectId?.name === CAMERA;
export const isProp = instance => instance?.objectId?.name === PROP ||
  instance?.properties?.some(p=>p.propertyId?.name === "model");
export const isSpatial = instance => isCamera(instance) || isProp(instance);

export function valuesOf(instance) {
  const result = isCamera(instance)
    ? {z:-256,yaw:180,pitch:0,fov:60,znear:1,zfar:16000,autoApply:true,useSurface:false}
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
export function patchSpatial(instance, patch, initialize = false) {
  const next = {...instance};
  const props = [...(instance.properties ?? [])];
  const current = valuesOf(instance);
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

// Apply local Y then X. The shared 2D layer renderer applies scale XY and Z rotation.
export function footprint(instance,models) {
  const {model,z,rotX=0,rotY=0,scaleZ=1} = valuesOf(instance);
  const box = models.get(model)?.bounds ?? [-12,-12,-12,12,12,12];
  const ax = -rotX*Math.PI/180, ay = -rotY*Math.PI/180;
  const sx = Math.sin(ax), cx = Math.cos(ax), sy = Math.sin(ay), cy = Math.cos(ay);
  const kx = instance.scaleX || 1, ky = instance.scaleY || 1;
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
  for (let i=0;i<8;i++) {
    const x = box[i&1 ? 3 : 0]*kx, y = box[i&2 ? 4 : 1]*ky, h = box[i&4 ? 5 : 2]*scaleZ;
    const px = (x*cy+h*sy)/kx, py = (y*cx-(h*cy-x*sy)*sx)/ky;
    left=Math.min(left,px); right=Math.max(right,px);
    top=Math.min(top,py); bottom=Math.max(bottom,py);
  }
  const width = Math.max(8/Math.abs(kx),right-left), height = Math.max(8/Math.abs(ky),bottom-top);
  return {width,height,xorigin:(width-left-right)/2,yorigin:(height-top-bottom)/2,
    label:isCamera(instance)?"Camera":model || "3D Prop",z};
}

export function drawSpatial(ctx,instance,models,screen,zoom) {
  const box = footprint(instance,models);
  const camera = isCamera(instance);
  ctx.save();
  ctx.translate(screen.x,screen.y);
  ctx.save();
  ctx.rotate(-instance.rotation*Math.PI/180 || 0);
  ctx.scale((instance.scaleX ?? 1)*zoom,(instance.scaleY ?? 1)*zoom);
  ctx.beginPath();
  ctx.rect(-box.xorigin,-box.yorigin,box.width,box.height);
  ctx.restore();
  ctx.fillStyle = camera ? "#ffbf5938" : "#38bfb947";
  ctx.strokeStyle = camera ? "#ffc67b" : "#70e4dc";
  ctx.lineWidth = 1.5;
  ctx.fill(); ctx.stroke();
  ctx.font = "bold 10px sans-serif";
  const name = box.label, badge = "Z " + Number(box.z.toFixed(2));
  const w = ctx.measureText(name).width+10, b = ctx.measureText(badge).width+8;
  const x = -(w+b)/2;
  ctx.fillStyle="#19252dea"; ctx.fillRect(x,-8,w,16);
  ctx.fillStyle=camera?"#704221":"#175754"; ctx.fillRect(x+w,-8,b,16);
  ctx.fillStyle="#ecffff"; ctx.textAlign="left"; ctx.textBaseline="middle";
  ctx.fillText(name,x+5,0); ctx.fillText(badge,x+w+4,0);
  ctx.restore();
}
