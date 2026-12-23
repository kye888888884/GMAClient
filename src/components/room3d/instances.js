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

// Room canvas coordinates. The inspector and room file always retain GM coordinates.
export function planePose(instance,plane) {
  if (plane!=="XZ" || !isSpatial(instance)) return instance;
  const p=valuesOf(instance);
  return {...instance,y:-p.z,scaleY:p.scaleZ??1,rotation:p.rotY??p.yaw??0};
}

export function patchPlane(instance,patch,plane) {
  if (plane!=="XZ" || !isSpatial(instance)) return {...instance,...patch};
  const {y,scaleY,rotation,...fields}=patch;
  if (y!=null) fields.z=-y;
  if (scaleY!=null) fields.scaleZ=scaleY;
  if (rotation!=null) fields[isCamera(instance)?"yaw":"rotY"]=rotation;
  return patchSpatial(instance,fields);
}

// GM matrix_build: rotate Y, X, Z, then apply world-axis scale and translation.
export function visitBounds(instance,models,visit) {
  const {model,z,rotX=0,rotY=0,scaleZ=1}=valuesOf(instance);
  const box=models.get(model)?.bounds??[-12,-12,-12,12,12,12];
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

export function footprint(instance,models,plane="XY") {
  const pose=planePose(instance,plane), angle=(pose.rotation??0)*Math.PI/180;
  const c=Math.cos(angle),s=Math.sin(angle),kx=pose.scaleX||1,ky=pose.scaleY||1;
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  visitBounds(instance,models,(x,y,z)=>{
    const dx=x-pose.x,dy=(plane==="XZ"?-z:y)-pose.y;
    const u=(dx*c-dy*s)/kx,v=(dx*s+dy*c)/ky;
    left=Math.min(left,u); right=Math.max(right,u);
    top=Math.min(top,v); bottom=Math.max(bottom,v);
  });
  const width=Math.max(8/Math.abs(kx),right-left),height=Math.max(8/Math.abs(ky),bottom-top);
  return {width,height,xorigin:(width-left-right)/2,yorigin:(height-top-bottom)/2};
}

export function drawSpatial(ctx,instance,models,screen,zoom,plane,rendered,label) {
  const camera=isCamera(instance);
  if (rendered && !label) return;
  const pose=planePose(instance,plane);
  ctx.save();
  ctx.translate(screen.x,screen.y);
  if (!rendered) {
    const box=footprint(instance,models,plane);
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
      ctx.rotate((pose.rotation||0)*-Math.PI/180);
      ctx.fillStyle="#ffc67b";ctx.beginPath();ctx.moveTo(-6,-6);ctx.lineTo(6,-6);ctx.lineTo(0,8);ctx.fill();
      ctx.rotate((pose.rotation||0)*Math.PI/180);
    }
  }
  if (label) {
    const values=valuesOf(instance);
    const caption=(camera?"Camera":values.model||"3D Prop")+"  ·  "+(plane==="XZ"?"Y "+instance.y:"Z "+values.z);
    ctx.font="bold 11px sans-serif";
    const w=ctx.measureText(caption).width+12;
    ctx.fillStyle="#19252deb";ctx.fillRect(-w/2,-31,w,18);
    ctx.fillStyle="#ecffff";ctx.textAlign="center";ctx.textBaseline="middle";
    ctx.fillText(caption,0,-22);
  }
  ctx.restore();
}
