import assert from "node:assert/strict";
import test from "node:test";
import loadManifold from "manifold-3d";
import { Vector3 } from "three";
import { booleanPart, replaceParts } from "../src/components/models3d/partBoolean.js";
import { simplifyPart, simplifyParts } from "../src/components/models3d/simplifyMesh.js";
import { newPart, editable, buildMeshes, compileMeshes } from "../src/components/models3d/geometry.js";
import { toEditable } from "../src/components/models3d/editableMesh.js";
import { validateModel } from "../project/models3d/model.js";
import { decodeGmvb } from "../src/shared/gmvbCodec.js";

const kernel = await loadManifold();
kernel.setup();
const box = (x=0, extra={})=>({...newPart("Box",0,"+Z"),width:10,depth:10,height:10,x,...extra});
const run = (op,...parts)=>booleanPart(kernel,parts,op);
function volume({editableMesh:{vertices,faces}}) {
  const edges = new Map();
  let volume = 0;
  for (const {indices,uv} of faces) {
    assert.equal(uv.length,3);
    assert.ok(uv.flat().every(Number.isFinite));
    const [a,b,c] = indices.map(id=>new Vector3(...vertices[id]));
    volume += a.dot(b.cross(c))/6;
    indices.forEach((id,i)=>{
      const next = indices[(i+1)%3];
      const edge = id+","+next;
      assert.ok(!edges.has(edge));
      edges.set(edge,next+","+id);
    });
  }
  for (const reverse of edges.values()) assert.ok(edges.has(reverse),"mesh must be closed");
  return Math.round(volume*1e6)/1e6;
}

test("coplanar boxes produce closed, editable solids with the expected volumes",()=>{
  const a = box(), b = box(4);
  for (const [op,expected] of Object.entries({union:1400,difference:400,intersection:600,xor:800})) {
    const result = run(op,a,b);
    assert.equal(volume(result),expected);
    assert.equal(volume(run("intersection",result,box(0,{width:60}))),expected);
  }
  assert.equal(run("difference",a,b).x,-3);
  assert.equal(run("difference",b,a).x,7);
});

test("three operands subtract every cutter from the first and use odd parity for XOR",()=>{
  const a = box(0), b = box(3), c = box(-3);
  assert.equal(volume(run("difference",b,a,c)),300);
  assert.equal(volume(run("intersection",b,a,c)),400);
  assert.equal(volume(run("union",b,a,c)),1600);
  assert.equal(volume(run("xor",b,a,c)),1000);
  assert.equal(volume(run("difference",a,box(-8),box(8))),600);
});

test("rotated primitives and edited faces retain UVs, slots and valid GMVB on both axes",()=>{
  for (const upAxis of ["+Z","-Y"]) {
    const a = {...newPart("Box",0,upAxis),materialSlot:7};
    a.editableMesh = toEditable(a);
    for (const face of a.editableMesh.faces) face.uv = face.indices.map(()=>[0.125,0.875]);
    for (const type of ["Ramp","Cylinder","Sphere"]) {
      const b = {...newPart(type,1,upAxis),x:12,z:6,rotY:15,rotZ:31,materialSlot:9};
      const result = run("difference",a,b);
      assert.ok(volume(result)>0);
      const {faces} = result.editableMesh;
      assert.deepEqual(new Set(faces.map(f=>f.materialSlot)),new Set([7,9]));
      assert.ok(faces.filter(f=>f.materialSlot===7).every(f=>f.uv.every(([u,v])=>
        Math.abs(u-.125)<1e-6 && Math.abs(v-.875)<1e-6)));
      const model = editable(validateModel(JSON.parse(JSON.stringify({
        name:"boolean",mode:"block",parts:[result],materials:{slot7:{spriteName:"sprBase"},slot9:{spriteName:"sprCut"}}
      })),0));
      const meshes = buildMeshes(model);
      const file = decodeGmvb(compileMeshes(meshes,model.materials));
      assert.deepEqual(file.submeshes.map(m=>m.spriteName).sort(),["sprBase","sprCut"]);
      meshes.forEach(m=>m.geometry.dispose());
    }
  }
});

test("empty results and open surfaces leave the inputs intact",()=>{
  const a = box(), b = box(12);
  const before = structuredClone([a,b]);
  assert.throws(()=>run("intersection",a,b),/비어/);
  assert.throws(()=>run("difference",a,a),/비어/);
  assert.throws(()=>run("xor",a,a),/비어/);
  assert.throws(()=>run("union",a,newPart("Plane")),/입체/);
  const open = toEditable(a);
  open.faces.pop();
  assert.throws(()=>run("union",{...a,editableMesh:open},b),/입체/);
  assert.deepEqual([a,b],before);
});

test("replacement preserves unselected order and can hide all originals",()=>{
  const parts = [box(4),box(100),box(),box(200)];
  const result = run("difference",parts[2],parts[0]);
  assert.deepEqual(replaceParts(parts,[2,0],result,false),{parts:[parts[1],result,parts[3]],index:1});
  assert.deepEqual(replaceParts(parts,[2,0],result,true),{
    parts:[{...parts[0],visible:false},parts[1],result,{...parts[2],visible:false},parts[3]],index:2
  });
  assert.ok(parts.every(p=>p.visible));
});

test("simplification dissolves diagonals, preserves volume and holes, and compiles after reload",()=>{
  const union=run("union",box(),box(4,{y:5,z:6}));
  const hole=run("difference",box(),box(0,{width:4,depth:4,height:20}));
  const source=[union,hole], snapshot=structuredClone(source);
  const {result,changed,before,after}=simplifyParts(source,{},true);
  assert.equal(changed,2);
  assert.ok(after.faces<before.faces);
  assert.equal(result[0].editableMesh.faces.length,12);
  assert.deepEqual(source,snapshot);
  result.forEach((part,i)=>{
    assert.equal(volume(run("intersection",part,box(0,{width:50,height:50,depth:50}))),volume(source[i]));
    assert.ok(part.editableMesh.faces.every(face=>face.indices.length===face.uv.length));
    const model=editable(validateModel(JSON.parse(JSON.stringify({name:"simplified",mode:"block",parts:[part]})),0));
    const meshes=buildMeshes(model);
    assert.equal(decodeGmvb(compileMeshes(meshes,model.materials)).submeshes.length,1);
    meshes.forEach(m=>m.geometry.dispose());
  });
});

test("UV seams, non-affine mappings, creases and material boundaries survive by default",()=>{
  const part=box();
  part.editableMesh={vertices:[[0,0,0],[1,0,0],[1,1,0],[0,1,0]],faces:[
    {indices:[0,1,2],materialSlot:0,uv:[[0,0],[1,0],[1,1]]},
    {indices:[0,2,3],materialSlot:0,uv:[[0,0],[1,1],[0,1]]}
  ]};
  const face=simplifyPart(part).editableMesh.faces[0];
  assert.equal(face.indices.length,4);
  assert.deepEqual(face.uv,face.indices.map(i=>part.editableMesh.vertices[i].slice(0,2)));
  const second=part.editableMesh.faces[1];
  second.uv[2]=[0,0.7];
  assert.equal(simplifyPart(part),part);
  second.uv[0]=[0.1,0];
  assert.equal(simplifyPart(part),part);
  assert.equal(simplifyPart(part,{},false).editableMesh.faces.length,1);
  second.materialSlot=1;
  assert.equal(simplifyPart(part,{},false),part);
  second.materialSlot=0;
  part.editableMesh.vertices[3][2]=0.2;
  assert.equal(simplifyPart(part,{},false),part);
});

test("redundant edge points disappear on both faces while loose geometry stays intact",()=>{
  const part=run("union",box(),box(4));
  const mesh=part.editableMesh;
  const start=mesh.vertices.push([50,10,0],[50,15,0],[50,20,0])-3;
  mesh.looseEdges=[[start,start+1]];
  const {after,result}=simplifyParts([part],{},false);
  assert.deepEqual(after,{vertices:11,faces:6,triangles:12});
  assert.deepEqual(result[0].editableMesh.looseEdges,[[8,9]]);
  assert.deepEqual(result[0].editableMesh.vertices.slice(-3),mesh.vertices.slice(-3));
  assert.equal(simplifyPart(result[0],{},false),result[0]);
});

test("cylinder cap centers dissolve without losing procedural UVs or changing a curved wall",()=>{
  for (const upAxis of ["+Z","-Y"]) {
    const part=newPart("Cylinder",0,upAxis);
    const mesh=simplifyPart(part).editableMesh;
    assert.equal(mesh.faces.length,part.segments+2);
    assert.equal(mesh.vertices.length,part.segments*2);
    assert.ok(mesh.faces.every(face=>face.uv.length===face.indices.length && face.uv.flat().every(Number.isFinite)));
    const sphere=newPart("Sphere",0,upAxis);
    assert.equal(simplifyPart(sphere),sphere);
  }
});

test("a dense flat grid simplifies to a quad in one operation",()=>{
  const n=32, stride=n+1;
  const vertices=Array.from({length:stride*stride},(_,i)=>[i%stride,Math.floor(i/stride),0]);
  const faces=[];
  for (let y=0;y<n;y++) for (let x=0;x<n;x++) {
    const a=y*stride+x;
    faces.push({indices:[a,a+1,a+stride+1],materialSlot:0},{indices:[a,a+stride+1,a+stride],materialSlot:0});
  }
  const {after}=simplifyParts([{...newPart("Plane"),editableMesh:{vertices,faces}}],{},true);
  assert.deepEqual(after,{vertices:4,faces:1,triangles:2});
});
