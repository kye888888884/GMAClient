import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMeshes, newPart, compileMeshes } from "../src/components/models3d/geometry.js";
import { toEditable } from "../src/components/models3d/editableMesh.js";
import { inspectTiledCurves } from "../project/mcpTools/model3dTools.js";
import { decodeGmvb, GMVB_STRIDE } from "../src/shared/gmvbCodec.js";

function sample(type,settings={}) {
  const part={...newPart(type),texRepeat:true,...settings};
  const model={mode:"block",parts:[part],materials:{}};
  const meshes=buildMeshes(model);
  return {model,part,meshes,...meshes[0].geometry.attributes};
}
const close=(a,b)=>assert.ok(Math.abs(a-b)<0.00002,a+" != "+b);
const span=(uv,start,count,axis)=>{
  const values=Array.from({length:count},(_,j)=>uv[axis](start+j));
  return Math.max(...values)-Math.min(...values);
};

for(const type of ["Sphere","Cylinder"]) {
  test(type+" keeps a closed period, matching ring positions and GMVB attributes",()=>{
    for(const segments of [5,8,17,32,64]) {
      const {model,meshes,position,uv}=sample(type,{segments});
      const check=inspectTiledCurves(model,meshes);
      assert.ok(check.shared>0);
      assert.equal(check.discontinuous,0);
      const wall=type==="Sphere"?uv.count:6*segments;
      close(span(uv,0,wall,"getX"),6);
      const bytes=decodeGmvb(compileMeshes(meshes,{})).submeshes[0].vertexData;
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      for(let i=0;i<position.count;i++) {
        assert.equal(view.getFloat32(i*GMVB_STRIDE+28,true),uv.getX(i));
        assert.equal(view.getFloat32(i*GMVB_STRIDE+32,true),uv.getY(i));
      }
      const row=type==="Sphere"?Math.ceil(segments/2)-1:2;
      const rings=new Map();
      for(let i=0;i<wall;i++) {
        if(type==="Sphere" && Math.abs(position.getY(i))>15.9999) continue;
        const key=[position.getX(i),position.getY(i),position.getZ(i)].map(x=>Math.round(x*10000)).join(",");
        if (rings.has(key)) {
          const j=rings.get(key),du=uv.getX(i)-uv.getX(j);
          close(du,Math.round(du));
          close(uv.getY(i),uv.getY(j));
        } else rings.set(key,i);
      }
      assert.equal(rings.size,segments*row);
      const poleSamples=type==="Sphere" ? 2*segments : 0;
      assert.equal(check.shared,wall-poleSamples-rings.size);
    }
  });

  test(type+" preserves UVs when switching to Edit mode and scaling a non-round primitive",()=>{
    for(const texRepeat of [true,false]) {
      const {model,part,position,uv}=sample(type,{segments:17,width:42,height:19,depth:31,texRepeat,rotX:23,rotY:34});
      const samples=new Set();
      function key(p,tex,i) {
        return [p.getX(i),p.getY(i),p.getZ(i),tex.getX(i),tex.getY(i)].map(x=>Math.round(x*1000)).join(",");
      }
      for (let i=0;i<position.count;i++) samples.add(key(position,uv,i));
      part.editableMesh=toEditable(part);
      const edit=buildMeshes(model)[0].geometry.attributes;
      const converted=new Set();
      for(let i=0;i<edit.position.count;i++) converted.add(key(edit.position,edit.uv,i));
      assert.deepEqual(converted,samples);
    }
  });
}

test("cap UVs share a center and use a separate planar projection",()=>{
  const n=12,{uv}=sample("Cylinder",{segments:n,width:48,depth:24,height:64});
  for (const start of [6*n,9*n]) {
    close(span(uv,start,3*n,"getX"),1.5-0.02);
    close(span(uv,start,3*n,"getY"),3-0.02);
    for(let i=start+2;i<start+3*n;i+=3) {
      close(uv.getX(i),0.75);close(uv.getY(i),1.5);
    }
  }
});

test("flat islands retain their physical repeats including ramp hypotenuse",()=>{
  for(const [type,surfaces] of [
    ["Plane",[[6,32,48]]],
    ["Box",[[12,48,64],[12,32,48],[12,32,64]]],
    ["Ramp",[[6,32,64],[6,32,48],[6,32,80],[3,64,48],[3,48,64]]]
  ]) {
    const {uv}=sample(type,{width:32,height:48,depth:64});
    let offset=0;
    for(const [size,w,h] of surfaces) {
      close(span(uv,offset,size,"getX"),w/16-0.02);
      close(span(uv,offset,size,"getY"),h/16-0.02);
      offset+=size;
    }
    assert.equal(offset,uv.count);
  }
});

test("agent inspection flags a broken shared UV and mismatched material wrapping",()=>{
  const {model,meshes,uv}=sample("Sphere");
  model.materials.slot0={texRepeat:false};
  uv.setX(2,uv.getX(2)+1);
  const check=inspectTiledCurves(model,meshes);
  assert.ok(check.discontinuous>0);
  assert.equal(check.warnings.length,2);
});
