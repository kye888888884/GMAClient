import * as THREE from "three";
import { decodeGmvb, GMVB_STRIDE } from "../../shared/gmvbCodec";
import { spriteTexture } from "../models3d/spriteTextures";
import { drawFloorLayer } from "./floor";
import { isSpatial } from "./instances";
import { uniqueLocalVertices } from "./vertexSnap";

export function makeFloor(width,height) {
  const material = new THREE.MeshBasicMaterial({color:0x383f46,side:THREE.DoubleSide,polygonOffset:true,
    polygonOffsetFactor:1,polygonOffsetUnits:1});
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(width,height),material);
  plane.position.set(width/2,height/2,0);
  const canvas = document.createElement("canvas");
  const ratio = Math.min(1,4096/Math.max(width,height));
  canvas.width = Math.max(1,Math.round(width*ratio));
  canvas.height = Math.max(1,Math.round(height*ratio));
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  const identity = (x,y)=>({x,y});
  let last = [], previousRevision, previousTiles;
  function update({floorLayers,tilesets,image,revision,abgrToCss},show) {
    plane.visible=!!show;
    if (!show) return;
    const layers = floorLayers.filter(l=>l.resourceType==="GMRBackgroundLayer" || l.resourceType==="GMRTileLayer");
    if (revision!==previousRevision || previousTiles!==tilesets || last.length!==layers.length ||
        layers.some((layer,i)=>layer!==last[i])) {
      last=layers; previousRevision=revision; previousTiles=tilesets;
      const ctx=canvas.getContext("2d");
      ctx.setTransform(canvas.width/width,0,0,canvas.height/height,0,0);
      ctx.imageSmoothingEnabled=false;
      ctx.fillStyle="#353b41"; ctx.fillRect(0,0,width,height);
      const props={width,height,roomWidth:width,roomHeight:height,view:{zoom:1},topLeft:{x:0,y:0},
        worldToScreen:identity,screenToWorld:identity,cssWidth:width,cssHeight:height,tileSetItems:tilesets,
        getSpriteImage:image,abgrToCss};
      for (const layer of layers) drawFloorLayer(ctx,layer,props);
      texture.needsUpdate=true;
    }
    if (!material.map) {
      material.map=texture;
      material.color.set(0xffffff);
      material.needsUpdate=true;
    }
  }
  return {plane,update,dispose(){texture.dispose();plane.geometry.dispose();material.dispose();plane.removeFromParent();}};
}

export function roomGrid(width,height,grid) {
  const points=[0,0,0, width,0,0, width,0,0, width,height,0, width,height,0, 0,height,0, 0,height,0, 0,0,0];
  for (let x=grid.gridX;x<width;x+=grid.gridX) points.push(x,0,0,x,height,0);
  for (let y=grid.gridY;y<height;y+=grid.gridY) points.push(0,y,0,width,y,0);
  const geometry=new THREE.BufferGeometry().setAttribute("position",new THREE.Float32BufferAttribute(points,3));
  return new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({color:grid.gridColor,transparent:true,opacity:grid.gridOpacity}));
}

function decodeMesh(sm,cache,versions,draw,report,revision) {
  const n=sm.vertexCount;
  const pos=new Float32Array(n*3),normal=new Float32Array(n*3),uv=new Float32Array(n*2),color=new Uint8Array(n*4);
  const bytes=sm.vertexData;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  for(let i=0;i<n;i++) {
    const start=i*GMVB_STRIDE;
    for(let k=0;k<3;k++) {
      pos[i*3+k]=view.getFloat32(start+4*k,true);
      normal[i*3+k]=view.getFloat32(start+12+4*k,true);
    }
    for(let k=0;k<4;k++) color[i*4+k]=bytes[start+24+k];
    uv[i*2]=view.getFloat32(start+28,true);
    uv[i*2+1]=view.getFloat32(start+32,true);
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute("position",new THREE.BufferAttribute(pos,3));
  geo.setAttribute("normal",new THREE.BufferAttribute(normal,3));
  geo.setAttribute("uv",new THREE.BufferAttribute(uv,2));
  geo.setAttribute("color",new THREE.BufferAttribute(color,4,true));
  const version=(versions.get(sm.spriteName)??0)+"-"+revision;
  const map=sm.spriteName?spriteTexture(cache,sm.spriteName,sm.subimg,sm.texRepeat,version,draw,report).texture:null;
  const material=new THREE.MeshLambertMaterial({map,vertexColors:true,side:THREE.DoubleSide,alphaTest:0.01});
  return new THREE.Mesh(geo,material);
}

// Geometry, materials and textures belong to the viewport, never to individual props.
export function sceneAssets(draw,report) {
  const cache=new Map();
  const spriteTextures=new Map();
  const spriteMaterials=new Map();
  const abort=new AbortController();
  const unitBoxGeo=new THREE.BoxGeometry(32,32,32);
  const placeholder=new THREE.Mesh(unitBoxGeo,
    new THREE.MeshBasicMaterial({wireframe:true,color:0xffa86a}));
  const cameraBody=new THREE.Mesh(new THREE.BoxGeometry(18,18,14),new THREE.MeshBasicMaterial({color:0xffc365}));
  function releaseResource(resource) {
    resource.promise.then(data=>{
      data?.meshes.forEach(m=>{m.geometry.dispose();m.material.dispose();});
      resource.textures.forEach(t=>t.dispose());
      resource.textures.clear();
    });
  }
  function retain(models) {
    for (const [name,resource] of cache) {
      const model=models.get(name);
      if (model && resource.version===(model.version??model.build.mtimeMs)) continue;
      cache.delete(name);
      releaseResource(resource);
    }
  }
  function template(model,versions) {
    const version=model.version??model.build.mtimeMs;
    if (!cache.has(model.name)) {
      const textures=new Map();
      const promise=fetch("/local/models3d/"+encodeURIComponent(model.name)+"/gmvb?v="+version,
        {signal:abort.signal,cache:"no-store"}).then(async response=>{
        if (!response.ok) throw new Error();
        const data=decodeGmvb(await response.arrayBuffer());
        if (abort.signal.aborted || !data.submeshes.length || cache.get(model.name)?.promise!==promise) return null;
        const meshes=data.submeshes.map(sm=>decodeMesh(sm,textures,versions,draw,report,version));
        return {meshes,vertices:uniqueLocalVertices(meshes)};
      }).catch(()=>{
        if (!abort.signal.aborted) report(model.name+" 모델 로드 실패 · 대체 상자로 표시합니다.");
        return null;
      });
      cache.set(model.name,{version,promise,textures});
    }
    return cache.get(model.name).promise;
  }
  function attach(root,model,versions,onReady,wireframe=false,spriteName="",boxInfo=null) {
    root.clear();
    root.userData.loaded=false;
    root.userData.uniqueLocalVertices=null;
    const applyBox=(mesh)=>{
      if (!boxInfo) return mesh;
      mesh.scale.set(boxInfo.w/32,boxInfo.h/32,boxInfo.d/32);
      mesh.position.set(boxInfo.cx,boxInfo.cy,boxInfo.cz);
      return mesh;
    };
    if (!model) {
      const boxMesh = !wireframe && spriteName
        ? (() => {
            const version=versions.get(spriteName)??0;
            const matKey=spriteName+":"+version;
            let material=spriteMaterials.get(matKey);
            if (!material) {
              const map=spriteTexture(spriteTextures,spriteName,0,false,version,draw,report).texture;
              material=new THREE.MeshLambertMaterial({map,side:THREE.DoubleSide,alphaTest:0.01});
              spriteMaterials.set(matKey,material);
            }
            return applyBox(new THREE.Mesh(unitBoxGeo,material));
          })()
        : applyBox(placeholder.clone());
      root.add(boxMesh);
      const w=boxInfo?.w??32, h=boxInfo?.h??32, d=boxInfo?.d??32;
      const cx=boxInfo?.cx??0, cy=boxInfo?.cy??0, cz=boxInfo?.cz??0;
      const hx=w*0.5, hy=h*0.5, hz=d*0.5;
      root.userData.uniqueLocalVertices=new Float32Array([
        cx-hx,cy-hy,cz-hz, cx+hx,cy-hy,cz-hz, cx-hx,cy+hy,cz-hz, cx+hx,cy+hy,cz-hz,
        cx-hx,cy-hy,cz+hz, cx+hx,cy-hy,cz+hz, cx-hx,cy+hy,cz+hz, cx+hx,cy+hy,cz+hz
      ]);
      return;
    }
    root.add(applyBox(placeholder.clone()));
    const resource=template(model,versions);
    root.userData.resource=resource;
    resource.then(data=>{
      if (abort.signal.aborted || !root.parent || root.userData.resource!==resource || !data) return;
      root.clear();
      for (const mesh of data.meshes) {
        const clone=mesh.clone();
        if (clone.material) clone.material.wireframe=wireframe;
        root.add(clone);
      }
      root.userData.uniqueLocalVertices=data.vertices;
      root.userData.loaded=true;
      onReady();
      draw();
    });
  }
  function dispose() {
    abort.abort();
    const release=m=>{m.geometry.dispose();m.material.dispose();};
    for (const resource of cache.values()) releaseResource(resource);
    cache.clear();
    for (const mat of spriteMaterials.values()) mat.dispose();
    spriteMaterials.clear();
    for (const tex of spriteTextures.values()) tex.dispose();
    spriteTextures.clear();
    placeholder.material.dispose();
    unitBoxGeo.dispose();
    release(cameraBody);
  }
  return {attach,dispose,retain,cameraBody};
}

// Siblings of the pickable roots so overlays never affect picking, framing or selection.
export function colliderOverlays(world) {
  const wire=new THREE.MeshBasicMaterial({color:0x20eee6,wireframe:true,transparent:true,
    opacity:0.8,depthTest:false,depthWrite:false});
  function remove(entry) {
    const overlay=entry.overlay;
    if (!overlay) return;
    overlay.removeFromParent();
    if (overlay.box) overlay.dispose();
    entry.overlay=null;
  }
  const rotation=new THREE.Matrix4();
  function transform({root,visual,cam,overlay,bounds,instance}) {
    if (cam) return;
    if (isSpatial(instance)) {
      // GM matrix_build applies world-axis scale after rotation for obj_gma_3d_prop.
      visual.matrix.makeScale(root.scale.x,root.scale.y,root.scale.z)
        .multiply(rotation.makeRotationFromQuaternion(root.quaternion)).setPosition(root.position);
    } else {
      // Regular GameMaker objects apply image_xscale/image_yscale before image_angle (T * R * S).
      visual.matrix.compose(root.position,root.quaternion,root.scale);
    }
    visual.matrixWorldNeedsUpdate=true;
    if (!overlay) return;
    if (overlay.box) {
      // Transform all eight GMVB bounds corners, exactly as the runtime does.
      overlay.box.min.fromArray(bounds);
      overlay.box.max.fromArray(bounds,3);
      overlay.box.applyMatrix4(visual.matrix);
    } else {
      overlay.matrix.copy(visual.matrix);
      overlay.matrixWorldNeedsUpdate=true;
    }
  }
  function sync(entry,enabled) {
    const {visual,values,bounds}=entry;
    const type=enabled && visual.userData.loaded ? values.collider : "none";
    if ((entry.overlay?.name??"none")!==type) {
      remove(entry);
      if (type==="aabb" && bounds) {
        entry.overlay=new THREE.Box3Helper(new THREE.Box3(),0x56ff62);
        Object.assign(entry.overlay.material,{transparent:true,depthTest:false,depthWrite:false});
      } else if (type==="mesh") {
        entry.overlay=new THREE.Group();
        entry.overlay.matrixAutoUpdate=false;
        for (const mesh of visual.children) entry.overlay.add(new THREE.Mesh(mesh.geometry,wire));
      } else return transform(entry);
      entry.overlay.name=type;
      entry.overlay.renderOrder=2;
      world.add(entry.overlay);
    }
    transform(entry);
  }
  return {sync,transform,remove,dispose:()=>wire.dispose()};
}

// Local -Z is the optical axis. Limit the illustrated far plane to keep the handle usable.
export function frustum(values,aspect) {
  const far=Math.min(128,Math.max(1,values.zfar));
  const near=Math.min(far,Math.max(0.01,values.znear));
  const corners=distance=>{
    const y=Math.tan(THREE.MathUtils.degToRad(THREE.MathUtils.clamp(values.fov,1,179))/2)*distance;
    const x=y*aspect;
    return [[-x,-y,-distance],[x,-y,-distance],[x,y,-distance],[-x,y,-distance]];
  };
  const a=corners(near),b=corners(far),points=[0,0,0,0,0,-far];
  for (let i=0;i<4;i++) {
    const j=(i+1)%4;
    points.push(...a[i],...a[j],...b[i],...b[j],...a[i],...b[i]);
  }
  const geo=new THREE.BufferGeometry().setAttribute("position",new THREE.Float32BufferAttribute(points,3));
  return new THREE.LineSegments(geo,new THREE.LineBasicMaterial({color:0xffc365}));
}
